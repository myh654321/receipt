# 把图片和文字交给模型并整理为报销字段。
from __future__ import annotations
import json
import base64
import hashlib
import struct
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

import backend.recognition as trace
from backend.receipt import calculate, amount
from decimal import Decimal

from backend.invoice import MAX_TEXT, load_model_config, request_json

MODEL_SLOT = threading.BoundedSemaphore(4)

DIRECT_PROMPT = """根据图片和补充文字，从完整的 information.json 的“输入.业务信息”中选择一种业务，根据选项和输入填写输入内容。
要求：日期格式2026-11-10，没说明默认今年今月；摘要形式为只有一句简短、自然的谓+宾，如“搭乘出租车”，不要出现日期；
超过1000元需要输出超千元说明；国内差旅无住宿费要写无住宿费说明；
多张发票编号如果重复只输出一张；
坐飞机默认经济舱，如有特殊说明按说明选择舱位；所有人只要坐高铁默认二等座；支付页提交保持默认；
行程费开始、结束日期如果没有时间信息默认当天到当天；地点只精确到城市;行程费票价要和实际报销金额一致；出差地点不包括出发城市；住宿地点只能有一个，就是住宿单上的地点；
国内差旅中，机票、高铁等票报成行程费，交通保险费报成其他费用，住宿费报成住宿费；
出租车默认是日常报销，高铁飞机默认国内差旅，保险单默认是国内差旅的其他费用，不要添加成行程；
超两万元的日常报销改为选合同支付，超两万元的资产报销勾选合同支付，属于设备的全都报销为资产报销而不是日常报销；
收款人默认本人，只有文字内容而不是图片指明报谁的时候，再选负责人或其他人员，只有选其他人员才在收款人姓名中填入姓名，选本人和负责人时收款人姓名留空；
说“报负责人”的时候收款人选项目负责人，“报本人”的时候收款人选本人，“报xxx”这种只要出现xxx名字的时候不管是谁，收款人都选其他人员；
没有“本人”“负责人”或名字时，比如“报特航”就是对公支付；
资产报销的预付款、质保金、其他费用，资产入库单的业务号就是资产入库单号；
资产报销总金额=资产明细金额-质保金额-预付金额+其他费用金额；
选择的业务中必填内容必须填入"""

def fill_direct(payload, root):
    if set(payload) != {"photos", "text"} or not isinstance(payload['text'], str) or len(payload['text']) > MAX_TEXT:
        raise ValueError('材料格式不正确')
    photos = payload['photos']
    if not isinstance(photos, list) or len(photos) > 20:
        raise ValueError('图片数量不正确')
    encoded_images, metadata = [], []
    total = 0
    for photo in photos:
        if not isinstance(photo, dict) or set(photo) != {'name', 'image'} or not isinstance(photo['name'], str) or len(photo['name']) > 500:
            raise ValueError('图片格式不正确')
        encoded = photo['image']
        if not isinstance(encoded, str) or len(encoded) > 14_000_000:
            raise ValueError('图片过大')
        try:
            image = base64.b64decode(encoded, validate=True)
        except ValueError:
            raise ValueError('图片编码不正确') from None
        if not 24 <= len(image) <= 10*1024*1024 or image[:16] != b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR':
            raise ValueError('图片格式不正确')
        width, height = struct.unpack('>II', image[16:24])
        if not width or not height or width*height > 40000000:
            raise ValueError('图片像素过大')
        total += len(image)
        if total > 75*1024*1024:
            raise ValueError('图片总量过大')
        encoded_images.append(encoded)
        metadata.append({'name': photo['name'], 'sha256': hashlib.sha256(image).hexdigest(), 'width': width, 'height': height})
    if not photos and not payload['text'].strip():
        raise ValueError('请添加图片或文字')


    information = json.loads((Path(root)/'information.json').read_text(encoding='utf-8-sig'))
    inputs = {'当前日期': datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m-%d'),
              '图片信息': metadata, '补充文字': payload['text'],
              'information.json': json.loads(json.dumps(information))}
    for section, money in [('预付款信息', '预付金额'), ('质保金信息', '质保金金额'), ('其他费用', '支出金额')]:
        inputs['information.json']['输入']['业务信息']['asset'][section] = [
            {money: row.get(money, '')}
            for row in inputs['information.json']['输入']['业务信息']['asset'][section]]
        inputs['information.json'].get('选项', {}).get('业务信息', {}).get('asset', {}).pop(section, None)

    trace_id = trace.new_id()
    trace.write(root, trace_id, 'direct.input', {'prompt': DIRECT_PROMPT, 'inputs': inputs})
    try:
        with trace.scope(root, trace_id):
            data = model_operation(root, lambda config: request_json({**config, 'loose_output': True}, inputs, DIRECT_PROMPT, images=encoded_images))
            if display_fill(data, information['输入'])['info'] is None:
                data = model_operation(root, lambda config: request_json({**config, 'loose_output': True}, inputs, DIRECT_PROMPT, images=encoded_images))
        trace.write(root, trace_id, 'direct.output', data)

        result = display_fill(data, information['输入'])
        if result['info'] is not None:
            prepare_fields(result['info'], information['输入'])
        if result['business'] == 'daily' and '费用明细' in result['业务信息']:
            result['业务信息']['费用明细'] = group_daily_costs(result['业务信息']['费用明细'])
        if result['info'] is not None:
            trace.write(root, trace_id, 'calculation', calculate(result, [], data))

        result['incomplete'] = not isinstance(data, dict) and not data
    except Exception as exc:
        trace.write(root, trace_id, 'direct.error', {'type': type(exc).__name__, 'message': str(exc)})
        result = display_fill({}, information['输入'])
        result['incomplete'] = True

    trace.write(root, trace_id, 'direct.result', result)


    return result
def display_fields(data, schema):


    if isinstance(schema, dict):
        if not isinstance(data, dict):
            return {}
        return {key: display_fields(value, schema[key]) for key, value in data.items() if key in schema}
    if isinstance(schema, list):
        values = data if isinstance(data, list) else [] if data is None else [data]
        return [display_fields(value, schema[0]) for value in values[:100]]
    if data is None:
        return None if isinstance(schema, (bool, int)) else ""
    if isinstance(schema, bool):
        if isinstance(data, bool):
            return data
        if str(data).strip().lower() in ("true", "1", "是", "有", "添加"):
            return True
        if str(data).strip().lower() in ("false", "0", "否", "无", "不添加"):
            return False
    if type(schema) is int and str(data).strip().isdigit():
        return int(str(data).strip())
    return (json.dumps(data, ensure_ascii=False) if isinstance(data, (dict, list)) else str(data)).strip()[:12000]


def display_fill(data, schema):
    value = data if isinstance(data, dict) else {}
    value = value.get("输入", value)
    labels = {"daily":"日常费用报销", "contract":"合同支付", "domestic":"国内差旅", "asset":"资产报销"}
    business = value.get("business", value.get("业务类型"))
    business = next((key for key, label in labels.items() if business in (key, label)), None)
    specific = value.get("业务信息", {})
    if business is None and isinstance(specific, dict):
        keys = [k for k in specific if k in labels]
        if len(keys) == 1:
            business = keys[0]
    if business is None:
        return {"business": None, "info": None}
    specific = specific.get(business, specific) if isinstance(specific, dict) else {}
    info = display_fields(value, schema)
    info["业务类型"] = labels[business]
    common = value.get("通用信息") if isinstance(value.get("通用信息"), dict) else value
    info["通用信息"] = display_fields(common, schema["通用信息"])
    info["业务信息"] = {business: display_fields(specific, schema["业务信息"][business])}
    return {"business": business, "通用信息": info["通用信息"],
            "业务信息": info["业务信息"][business], "info": info}


def prepare_fields(info, defaults):
    business = info.get('业务类型')
    common = info.get('通用信息', {})
    if business == '资产报销':
        data = info['业务信息']['asset']
        assets = data.get('资产明细', [])
        for section, flag, money in [('预付款信息', '有预付款', '预付金额'), ('质保金信息', '有质保金', '质保金金额'), ('其他费用', '有其他费用', '支出金额')]:
            enabled = data.get(flag) is True
            data[flag] = enabled
            rows = data.get(section) or [{}]
            data[section] = []
            if enabled:
                for index, values in enumerate(rows):
                    row = dict(defaults['业务信息']['asset'][section][0])
                    row[money] = values.get(money, row.get(money, ''))
                    asset = assets[0] if len(assets) == 1 else assets[index] if index < len(assets) else {}
                    row['支出内容'] = asset.get('支出内容', '')
                    row['经费编号'] = common.get('经费编号', '')
                    data[section].append(row)
    if business != '国内差旅':
        return
    data = info['业务信息']['domestic']
    people = [person for person in data.get('差旅人员', []) if person.get('姓名')]
    invoices = info.setdefault('发票清单', [])
    for section, enabled in [('行程', data.get('添加行程') is not False),
                             ('住宿', data.get('添加住宿') is not False),
                             ('伙食补助明细', data.get('伙食补助') == '包干发放'),
                             ('市内交通补助明细', data.get('市内交通补助') == '包干发放')]:
        if not enabled:
            continue
        allowance = section.endswith('补助明细')
        rows = data.setdefault(section, []) if allowance else data.get(section, [])
        if allowance:
            while len(rows) < len(people):
                rows.append(dict(defaults['业务信息']['domestic'][section][0]))
        for index, row in enumerate(rows):
            person = people[index] if allowance and index < len(people) else people[0] if len(people) == 1 else None
            if not row.get('出差人员') and person:
                row['出差人员'] = person['姓名']
            if section != '行程':
                for key, source in [('开始日期', '出差开始日期'), ('结束日期', '出差结束日期')]:
                    if not row.get(key):
                        row[key] = data.get(source, '')
            if row.get('发票号码') and not any((item.get('发票代码', ''), item.get('发票号码')) == (row.get('发票代码', ''), row['发票号码']) for item in invoices):
                invoices.append({'发票代码': row.get('发票代码', ''), '发票号码': row['发票号码']})


def fill_material(payload, root):
    if isinstance(payload, dict) and 'photos' in payload:
        return fill_direct(payload, root)
    raise ValueError("材料格式不正确：请使用 photos 和 text")


def group_daily_costs(rows):
    groups = {}
    for row in rows:
        groups.setdefault((row.get('项目', ''), row.get('子项目', '')), []).append(row)
    merged = []
    for (project, subproject), entries in groups.items():
        if len(entries) == 1:
            merged.append(entries[0])
            continue
        values = [amount(row.get('金额', '')) for row in entries]
        counts = [row.get('附件张数') for row in entries]
        merged.append({'项目': project, '子项目': subproject,
                       '摘要': '；'.join(dict.fromkeys(row['摘要'] for row in entries if row.get('摘要'))),
                       '附件张数': sum(counts) if all(type(n) is int for n in counts) else None,
                       '金额': format(sum(values, Decimal(0)), '.2f') if all(v is not None for v in values) else ''})
    return merged


def model_operation(root, action):


    config = load_model_config(root)
    if not MODEL_SLOT.acquire(blocking=False):
        raise ValueError("正在整理，请等待完成")
    try:
        return action(config)
    finally:
        MODEL_SLOT.release()

