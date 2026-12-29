# 读取模型配置并发送图片和文字请求。
"""提供模型配置、能力信息和 HTTP 图文请求。"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request


ROOT = Path(__file__).resolve().parents[1]
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_TEXT = 40000
MAX_RESPONSE = 1024 * 1024
def endpoint(value):
    if not isinstance(value, str):
        raise ValueError("模型 API 地址格式不正确")
    value = value.strip().rstrip("/")
    try:
        parsed = urllib.parse.urlsplit(value)
    except ValueError:
        raise ValueError("模型 API 地址格式不正确") from None
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
            or parsed.query or parsed.fragment or any(char.isspace() for char in value)):
        raise ValueError("模型 API 必须使用无账号、查询参数和片段的 HTTPS 地址")
    if parsed.hostname == "api.deepseek.com" and parsed.path in ("", "/v1"):
        value += "/chat/completions"
    elif parsed.hostname == "open.bigmodel.cn" and parsed.path == "/api/paas/v4":
        value += "/chat/completions"
    if not value.endswith("/chat/completions"):
        raise ValueError("模型 API 地址必须以 /chat/completions 结尾")
    if parsed.hostname == "open.bigmodel.cn" and urllib.parse.urlsplit(value).path != "/api/paas/v4/chat/completions":
        raise ValueError("智谱 API 地址必须包含 /api/paas/v4/chat/completions")
    return value


def _read_env(path):
    values = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        k, v = line.split("=", 1)
        k, v = k.strip(), v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
            v = v[1:-1]
        if k:
            values[k] = v
    return values


def load_model_config(root=ROOT):
    env_values = _read_env(Path(root) / ".env")
    keys = ("MODEL_API_URL", "MODEL_NAME", "MODEL_API_KEY")
    raw = {k: (env_values.get(k) or os.environ.get(k, "")).strip() for k in keys}
    if not all(raw.values()):
        raise ValueError("模型配置不完整，请检查 .env 中的 MODEL_API_URL、MODEL_NAME、MODEL_API_KEY")
    if any(any(ord(char) < 32 or ord(char) == 127 for char in value) for value in raw.values()):
        raise ValueError("模型配置含无效控制字符，请联系维护人员")
    return {"url": endpoint(raw["MODEL_API_URL"]), "model": raw["MODEL_NAME"], "key": raw["MODEL_API_KEY"]}


def _recover_loose_json(candidate):
    fixed = re.sub(r'("[^"\\]+"\s*:\s*)"([^"\\]+"\s*:)', r'\1"", "\2', candidate)
    try:
        return json.loads(fixed)
    except ValueError:
        pass
    decoder = json.JSONDecoder()
    def pick(key):
        m = re.search(r'"' + re.escape(key) + r'"\s*:\s*([\{\["])', fixed)
        if not m:
            return None
        try:
            return decoder.raw_decode(fixed[m.start(1):])[0]
        except ValueError:
            return None
    partial, businesses = {}, {}
    for key in ("业务类型", "business", "发票清单", "通用信息"):
        val = pick(key)
        if val is not None:
            partial[key] = val
    for key in ("daily", "contract", "domestic", "asset"):
        val = pick(key)
        if isinstance(val, dict):
            businesses[key] = val
    if businesses:
        partial["业务信息"] = businesses
    if partial.get("业务类型") or partial.get("business") or len(businesses) == 1:
        return partial
    pattern = r"[\{\[]" if fixed.lstrip().startswith("[") else r"\{"
    for match in re.finditer(pattern, fixed):
        try:
            return decoder.raw_decode(fixed[match.start():])[0]
        except ValueError:
            continue
    return candidate


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request_json(config, inputs, prompt, images=None):
    body = {"model": config["model"], "messages": [
        {"role": "system", "content": prompt},
        {"role": "user", "content": json.dumps(inputs, ensure_ascii=False)}],
        "stream": False, "response_format": {"type": "json_object"}, "max_tokens": 16384,"reasoning_effort": "low"}
    if images:
        body["messages"][1]["content"] = [
            {"type": "text", "text": json.dumps(inputs, ensure_ascii=False)},
            *[{"type": "image_url", "image_url": {"url": "data:image/png;base64," + encoded}} for encoded in images]]
    if "".join(char for char in config["model"].lower() if char.isalnum()) == "glm47flash":
        body["thinking"] = {"type": "disabled"}
    request = urllib.request.Request(config["url"], json.dumps(body).encode("utf-8"),
                                     {"Content-Type": "application/json", "Authorization": "Bearer " + config["key"]})
    try:
        if sys.platform == "win32":
            context = ssl.create_default_context()
        else:
            import certifi
            context = ssl.create_default_context(cafile=certifi.where())
        with urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(context=context)).open(request, timeout=90) as response:
            raw = response.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            raise ValueError("模型响应过大")
        from backend.recognition import model_response
        model_response(raw.decode("utf-8", errors="replace"))
        envelope = json.loads(raw)
        choice = envelope["choices"][0]
        if not config.get("loose_output") and choice.get("finish_reason") not in (None, "stop"):
            raise ValueError("模型回答不完整，请手动重试")
        content = choice["message"]["content"]
        if isinstance(content, list):
            if not all(isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str) for part in content):
                raise ValueError("模型返回不支持的内容块")
            content = "".join(part["text"] for part in content)
        if not isinstance(content, str):
            raise ValueError("模型未返回文字")
        if config.get("loose_output"):
            candidate = content.strip().lstrip("\ufeff")
            if candidate.startswith("```"):
                candidate = "\n".join(candidate.splitlines()[1:])
                if candidate.rstrip().endswith("```"):
                    candidate = candidate.rstrip()[:-3]
            try:
                return json.loads(candidate)
            except (ValueError, TypeError):
                return _recover_loose_json(candidate)
        content = content.strip().lstrip("\ufeff")
        if content.startswith("```"):
            lines = content.splitlines()
            if lines[0].lower() not in ("```", "```json") or lines[-1] != "```":
                raise ValueError("模型 JSON 代码块不完整")
            content = "\n".join(lines[1:-1])
        return json.loads(content)
    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            raise ValueError("模型 API 繁忙或限流（HTTP 429），请稍后手动重试；原表单仍保留") from None
        raise ValueError(f"模型 API 返回 HTTP {exc.code}，请联系维护人员检查配置；原表单仍保留") from None
    except (urllib.error.URLError, TimeoutError):
        raise ValueError("模型 API 连接失败或超时，请稍后手动重试；原表单仍保留") from None
    except (KeyError, IndexError, TypeError, json.JSONDecodeError, UnicodeError):
        raise ValueError("模型 API 返回格式不正确；未回填任何内容") from None