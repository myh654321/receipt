# 计算票据金额和报销合计。
from decimal import Decimal
import re


def amount(value):
    text = str(value).strip().replace(',', '')
    text = re.sub(r'^[￥¥]\s*|元$', '', text).strip()
    return Decimal(text) if re.fullmatch(r'\d{1,9}(?:\.\d{1,2})?', text) else None


def calculate(result, images=None, raw=None):
    business = result['business']
    specific = result['业务信息']
    costs = specific.get('费用明细', [])
    groups = []
    if business in ('daily', 'contract'):
        groups = [(costs, ('金额',))]
    elif business == 'domestic':
        groups = [(specific.get('行程', []), ('实报金额', '票价(元)')),
                  (specific.get('住宿', []), ('实报金额', '住宿金额')),
                  (specific.get('伙食补助明细', []), ('报销补助金额',)),
                  (specific.get('市内交通补助明细', []), ('报销补助金额',))]
    values = []
    if business == 'domestic' and specific.get('其他费用个数'):
        other = amount(specific.get('其他费用合计金额', ''))
        if other is None:
            return {'status': 'incomplete_rows'}
        values.append(other)
    for rows, keys in groups:
        for row in rows:
            val = next((row[k] for k in keys if row.get(k) not in (None, '')), '')
            parsed = amount(val)
            if parsed is None:
                return {'status': 'incomplete_rows'}
            values.append(parsed)
    if values:
        total = format(sum(values, Decimal(0)), '.2f')
        previous = result['通用信息'].get('报销总额')
        result['通用信息']['报销总额'] = total
        return {'status': 'summed', 'components': [str(v) for v in values],
                'model_total': previous, 'total': total}
    return {'status': 'no_complete_components'}
