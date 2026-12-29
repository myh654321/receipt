# 检查directfill相关功能是否正常。
import base64
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import material as material
import backend.invoice as transport

PNG = base64.b64encode(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR' + (10).to_bytes(4, 'big') * 2).decode()


class DirectTests(unittest.TestCase):
    def test_actual_trip_sources_and_invoice_identity_survive_without_defaults(self):
        schema=json.loads((ROOT / "information.json").read_text(encoding="utf-8-sig"))["输入"]
        trip=schema['业务信息']['domestic']['行程'][0]
        for key in ('出差人员','开始日期','结束日期','出发地','到达地','发票号码'):
            self.assertIn(key,trip)
        self.assertIn('发票号码',schema['业务信息']['domestic']['住宿'][0])
        rows=[{'发票号码':'001234','出差人员':'测试甲','开始日期':'2026-11-10',
               '结束日期':'2026-11-10','出发地':'深圳','到达地':'武汉'},
              {'发票号码':'001234','出发地':'武汉','到达地':'北京'},
              {'发票号码':'005678','出发地':'北京','到达地':'上海'}]
        answer={'business':'domestic','业务信息':{'行程':rows,'住宿':[]}}
        with patch.object(material,'load_model_config',return_value={}),patch.object(material,'request_json',return_value=answer):
            result=material.fill_material({'photos':[],'text':'按票据实际交通段整理'},ROOT)
        domestic=result['info']['业务信息']['domestic']
        self.assertEqual(len(domestic['行程']),3)
        for expected,actual in zip(rows,domestic['行程']):
            for key,value in expected.items():
                self.assertEqual(actual[key],value)
            self.assertNotIn('票价(元)',actual)
        self.assertNotIn('开始日期',domestic['行程'][1])
        self.assertEqual(domestic['住宿'],[])
        empty=material.display_fill({'business':'domestic','业务信息':{}}, json.loads((ROOT / "information.json").read_text(encoding="utf-8-sig"))["输入"])["info"]
        self.assertEqual(empty['业务信息']['domestic'],{})

    def test_complete_information_input_and_asset_output(self):
        configuration=json.loads((ROOT/'information.json').read_text(encoding='utf-8-sig'))
        response={'业务类型':'资产报销','通用信息':{},'业务信息':{'asset':{'字段':{'请输入资产入库单':'2611110040'},'资产明细':[{'支出内容':'办公用品','金额':'1000.50'}],'有其他费用':True,'其他费用':[{'支出内容':'办公用品','支出金额':'123.45'}]}}}
        with patch.object(material,'load_model_config',return_value={}),patch.object(material,'request_json',return_value=response) as request,patch.object(material.trace,'write'):
            result=material.fill_material({'photos':[],'text':'资产报销'},ROOT)
        model_asset=request.call_args.args[1]['information.json']['输入']['业务信息']['asset']
        for section in ('预付款信息','质保金信息','其他费用'):
            self.assertNotIn('支出内容',model_asset[section][0])
            self.assertNotIn('经费编号',model_asset[section][0])
        self.assertIn('预付金额',model_asset['预付款信息'][0])
        self.assertIn('质保金金额',model_asset['质保金信息'][0])
        self.assertIn('支出金额',model_asset['其他费用'][0])
        self.assertIn('金额',model_asset['资产明细'][0])
        self.assertEqual(result['业务信息']['资产明细'][0]['金额'],'1000.50')
        self.assertIn('有其他费用',model_asset)
        self.assertNotIn('业务可填字段',request.call_args.args[1])
        self.assertNotIn('选项目录',request.call_args.args[1])
        self.assertFalse(hasattr(material,'model_field_schema'))
        self.assertEqual(result['info']['业务信息']['asset']['其他费用'][0]['支出内容'],'办公用品')
        self.assertEqual(result['info']['业务信息']['asset']['其他费用'][0]['支出金额'],'123.45')
        self.assertEqual(result['info']['业务信息']['asset']['字段']['请输入资产入库单'],'2611110040')

    def test_asset_optional_rows_require_explicit_flags(self):
        defaults=json.loads((ROOT/'information.json').read_text(encoding='utf-8'))['输入']
        info={'业务类型':'资产报销','通用信息':{'经费编号':'FUND'},'业务信息':{'asset':{
            '有预付款':True,'有质保金':False,'其他费用':[{'支出金额':'999'}]}}}
        material.prepare_fields(info,defaults)
        asset=info['业务信息']['asset']
        self.assertEqual(asset['质保金信息'],[])
        self.assertEqual(asset['其他费用'],[])
        self.assertEqual(asset['预付款信息'][0]['经费编号'],'FUND')
        self.assertEqual(asset['预付款信息'][0]['预付金额'],'')

    def test_asset_costs_use_asset_choices_and_preserve_amounts(self):
        defaults=json.loads((ROOT/'information.json').read_text(encoding='utf-8'))['输入']
        data={'资产明细':[{'支出内容':'专用设备购置'}]}
        for section,flag,money in [('预付款信息','有预付款','预付金额'),('质保金信息','有质保金','质保金金额'),('其他费用','有其他费用','支出金额')]:
            data[flag]=True
            data[section]=[{money:'123.45','支出内容':'错误选项','经费编号':'错误编号'},{money:'0'}]
        material.prepare_fields({'业务类型':'资产报销','通用信息':{'经费编号':'FUND'},'业务信息':{'asset':data}},defaults)
        for section,money in [('预付款信息','预付金额'),('质保金信息','质保金金额'),('其他费用','支出金额')]:
            self.assertEqual([row[money] for row in data[section]],['123.45','0'])
            for row in data[section]:
                self.assertEqual(row['支出内容'],'专用设备购置')
                self.assertEqual(row['经费编号'],'FUND')

    def test_only_current_model_entry_is_callable(self):
        for name in ('IMAGE_PROMPT','FILL_PROMPT','extract_material','normalize_records','normalize_fill'):
            self.assertFalse(hasattr(material,name),name)
        for name in ('PROMPT','recognize_image','extract_fields','request_model'):
            self.assertFalse(hasattr(transport,name),name)




    def test_images_text_one_call_program_sum_no_ocr(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ['information.json']:
                (root/name).write_bytes((ROOT/name).read_bytes())
            response = {'business': 'daily', '通用信息': {'报销总额': '999'},
                        '业务信息': {'费用明细': [{'金额': value} for value in ['119', '92', '102.50', '49']]}}
            with patch.object(material, 'load_model_config', return_value={}), patch.object(material, 'request_json', return_value=response) as request, patch.object(transport, 'recognize_image', create=True) as ocr:
                result = material.fill_material({'photos': [{'name': '票据.png', 'image': PNG}], 'text': '出租车报销'}, root)
            request.assert_called_once()
            ocr.assert_not_called()
            self.assertEqual(request.call_args.kwargs['images'], [PNG])
            self.assertEqual(request.call_args.args[1]['补充文字'], '出租车报销')
            self.assertEqual(result['info']['通用信息']['报销总额'], '362.50')
            self.assertNotIn('收款人',result['info']['通用信息'])
            logs = next((root/'logs').rglob('events.jsonl')).read_text(encoding='utf-8')
            self.assertIn('direct.input', logs)
            self.assertIn('direct.output', logs)
            self.assertNotIn(PNG, logs)




    def test_filter_preserves_model_values_without_filling_defaults(self):
        configuration=json.loads((ROOT/'information.json').read_text(encoding='utf-8-sig'))
        answer={'输入':{'业务类型':'国内差旅','通用信息':{'经费编号':'','额外字段':'删除'},'业务信息':{'domestic':{'差旅人员':[{'姓名':'测试甲'}],'行程':[]}},'提交支付页':False}}
        with patch.object(material,'load_model_config',return_value={}),patch.object(material,'request_json',return_value=answer),patch.object(material.trace,'write'):
            result=material.fill_material({'photos':[],'text':'报负责人'},ROOT)
        self.assertEqual(result['info']['通用信息'],{'经费编号':''})
        self.assertEqual(result['info']['业务信息']['domestic'],{'差旅人员':[{'姓名':'测试甲'}],'行程':[]})
        self.assertIs(result['info']['提交支付页'],False)
        for name in ('field_schema','model_field_schema','input_information','blank_fields','combine_fields','build_information','apply_recipient_text'):
            self.assertFalse(hasattr(material,name))

    def test_daily_merge_keeps_categories_and_contract_rows(self):
        rows=[{'项目':'交通','子项目':'出租车','摘要':'去机场','附件张数':1,'金额':'100.10'},
              {'项目':'交通','子项目':'出租车','摘要':'去机场','附件张数':2,'金额':'50.20'},
              {'项目':'交通','子项目':'公交车','摘要':'返回学校','附件张数':1,'金额':'2.00'}]
        for business in ('daily','contract'):
            answer={'business':business,'业务信息':{'费用明细':rows}}
            with patch.object(material,'load_model_config',return_value={}),patch.object(material,'request_json',return_value=answer),patch.object(material.trace,'write'):
                result=material.fill_material({'photos':[],'text':'费用'},ROOT)
            costs=result['info']['业务信息'][business]['费用明细']
            self.assertEqual(len(costs),2 if business=='daily' else 3)
            self.assertEqual(result['info']['通用信息']['报销总额'],'152.30')
            if business=='daily':
                self.assertEqual(costs[0],{'项目':'交通','子项目':'出租车','摘要':'去机场','附件张数':3,'金额':'150.30'})

    def test_transport_sends_images_in_same_message(self):
        config = {'model': 'deepseek-flash', 'url': 'https://api.deepseek.com/chat/completions', 'key': 'test'}
        with patch.object(transport.urllib.request, 'build_opener') as opener:
            opener.return_value.open.return_value.__enter__.return_value.read.return_value = json.dumps({'choices': [{'finish_reason': 'stop', 'message': {'content': '{"business":"daily"}'}}]}).encode()
            transport.request_json(config, {'补充文字': '测试'}, material.DIRECT_PROMPT, images=[PNG, PNG])
            request = opener.return_value.open.call_args.args[0]
            body = json.loads(request.data)
            content = body['messages'][1]['content']
            self.assertEqual(len(content), 3)
            self.assertEqual(content[0]['type'], 'text')
            self.assertEqual(content[1]['image_url']['url'], 'data:image/png;base64,'+PNG)

    def test_invalid_image_does_not_call_api(self):
        with patch.object(material, 'request_json') as request:
            for photo in [{'name': 'bad', 'image': 'bad'}, {'name': 'bad', 'image': 'a'*14_000_001}]:
                with self.assertRaises(ValueError):
                    material.fill_material({'photos': [photo], 'text': ''}, ROOT)
            request.assert_not_called()


if __name__ == '__main__':
    unittest.main()
