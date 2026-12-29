# 浏览器扩展的识别后端（FastAPI）：提供配置、PDF 转图、识别和扩展打包下载。
import io
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'vendor'))

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

PORT = 8765
EXT = ROOT / 'extension'
MAX_BODY = 110_000_000

app = FastAPI(title='receipt4-extension-server', docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(
    CORSMiddleware,
    allow_origins=['*'],
    allow_methods=['GET', 'POST', 'OPTIONS'],
    allow_headers=['Content-Type'],
)


def version():
    return json.loads((EXT / 'manifest.json').read_text(encoding='utf-8'))['version']


def build_zip(server):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for path in sorted(EXT.rglob('*')):
            if path.is_file():
                data = path.read_bytes()
                if path.name == 'config.js':
                    data = f"const SERVER = '{server}';\n".encode('utf-8')
                z.writestr('receipt-extension/' + path.relative_to(EXT).as_posix(), data)
    return out.getvalue()


@app.get('/api/version')
def api_version():
    return {'ok': True, 'version': version()}


@app.get('/extension.zip')
def api_zip(request: Request):
    host = request.headers.get('host', f'127.0.0.1:{PORT}')
    return Response(build_zip('http://' + host), media_type='application/zip')


@app.get('/api/config')
def api_config():
    info = json.loads((ROOT / 'information.json').read_text(encoding='utf-8-sig'))
    return {'ok': True, 'options': info['选项']}


@app.post('/api/pdf')
async def api_pdf(request: Request):
    raw = await request.body()
    if not 0 < len(raw) <= MAX_BODY:
        return JSONResponse({'ok': False, 'message': '提交内容为空或过大'}, status_code=400)
    try:
        from backend.pdf import import_pdf
        result = await run_in_threadpool(import_pdf, raw)
        return {'ok': True, **result}
    except ValueError as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=400)
    except Exception:
        return JSONResponse({'ok': False, 'message': 'PDF 解析失败'}, status_code=500)


@app.post('/api/recognize')
async def api_recognize(request: Request):
    raw = await request.body()
    if not 0 < len(raw) <= MAX_BODY:
        return JSONResponse({'ok': False, 'message': '提交内容为空或过大'}, status_code=400)
    try:
        payload = json.loads(raw)
        from material import fill_material
        result = await run_in_threadpool(fill_material, payload, ROOT)
        return {'ok': True, **result}
    except ValueError as exc:
        return JSONResponse({'ok': False, 'message': str(exc)}, status_code=400)
    except Exception:
        return JSONResponse({'ok': False, 'message': '识别未完成，请重试或手工填写'}, status_code=500)


if __name__ == '__main__':
    import uvicorn
    print(f'识别服务：http://127.0.0.1:{PORT}')
    print(f'扩展下载：http://<本机地址>:{PORT}/extension.zip', flush=True)
    uvicorn.run(app, host='0.0.0.0', port=PORT, access_log=False)
