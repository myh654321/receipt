# 把上传的 PDF 转成图片。
"""PDF 附件在内存中逐页转为 PNG，交给现有图片识别入口。"""
import base64
import io
import math
import threading
from pathlib import PurePosixPath

MAX_PDF_BYTES = 50 * 1024 * 1024
_RENDER_LOCK = threading.Lock()


def import_pdf(raw, name='材料.pdf', max_pages=20):
    if not raw or len(raw) > MAX_PDF_BYTES:
        raise ValueError('PDF 必须小于等于 50 MiB')
    import pypdfium2 as pdfium
    images, total = [], 0
    name = PurePosixPath(name).name
    with _RENDER_LOCK:
        try:
            with pdfium.PdfDocument(raw) as document:
                if not 0 < len(document) <= max_pages:
                    raise ValueError('图片和PDF页数合计最多20张，请分批上传')
                document.init_forms()
                for index in range(len(document)):
                    page = document[index]
                    try:
                        width, height = page.get_size()
                        if not all(math.isfinite(n) and n > 0 for n in (width, height)):
                            raise ValueError('PDF页面尺寸无效')
                        scale = min(2, 3600 / max(width, height))
                        bitmap = page.render(scale=scale)
                        try:
                            with bitmap.to_pil() as image:
                                output = io.BytesIO()
                                image.save(output, format='PNG')
                                png = output.getvalue()
                        finally:
                            bitmap.close()
                        total += len(png)
                        if len(png) > 10 * 1024 * 1024 or total > 75 * 1024 * 1024:
                            raise ValueError('PDF转图片后过大，请分批上传')
                        images.append({'name':f'{name} 第{index+1}页.png', 'mime':'image/png',
                                       'data':base64.b64encode(png).decode('ascii')})
                    finally:
                        page.close()
        except pdfium.PdfiumError:
            raise ValueError('PDF损坏或已加密，请上传可直接打开的PDF') from None
    return {'text':'', 'images':images, 'skipped':[]}
