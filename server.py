import json
import os
import shlex
import subprocess
import sys
import asyncio
import shutil
import uuid
from pathlib import Path
from typing import Optional

from starlette.applications import Starlette
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, FileResponse, PlainTextResponse, Response
from starlette.routing import Route, Mount
from starlette.staticfiles import StaticFiles
from sse_starlette.sse import EventSourceResponse


PROJECT_ROOT = Path(__file__).parent
DOWNLOADS_DIR = PROJECT_ROOT / "downloads"
DOWNLOADS_DIR.mkdir(parents=True, exist_ok=True)


def _is_safe_path(base: Path, target: Path) -> bool:
    try:
        return base.resolve(strict=False) in target.resolve(strict=False).parents or base.resolve(strict=False) == target.resolve(strict=False)
    except Exception:
        return False


async def health(_: Request) -> Response:
    return PlainTextResponse("ok")


async def download(request: Request) -> Response:
    try:
        payload = await request.json()
    except Exception:
        payload = {}

    url: Optional[str] = payload.get("url") if isinstance(payload, dict) else None
    if not url or not isinstance(url, str):
        return JSONResponse({"ok": False, "error": "missing url"}, status_code=400)

    # 输出模板：标题-视频ID.扩展名，合并为 mp4
    output_template = str(DOWNLOADS_DIR / "%(title)s-%(id)s.%(ext)s")

    cmd = [
        sys.executable,
        "-m",
        "yt_dlp",
        "-q",
        "--no-warnings",
        "--no-playlist",
        "-f",
        "bv*+ba/best",
        "--merge-output-format",
        "mp4",
        "-o",
        output_template,
        "--print",
        "after_move:filepath",
        url,
    ]

    try:
        completed = subprocess.run(
            cmd,
            check=True,
            capture_output=True,
            text=True,
        )
    except subprocess.CalledProcessError as e:
        stderr_tail = (e.stderr or "").splitlines()[-10:]
        stdout_tail = (e.stdout or "").splitlines()[-10:]
        return JSONResponse(
            {
                "ok": False,
                "error": "yt-dlp failed",
                "detail": "\n".join(stdout_tail + stderr_tail),
            },
            status_code=500,
        )

    # 解析最后一个非空行作为文件路径
    lines = [ln.strip() for ln in (completed.stdout or "").splitlines() if ln.strip()]
    if not lines:
        return JSONResponse({"ok": False, "error": "no output from yt-dlp"}, status_code=500)

    filepath = Path(lines[-1])
    # 有时相对路径，转绝对
    if not filepath.is_absolute():
        filepath = (Path.cwd() / filepath).resolve()

    # 安全校验与存在性检查
    if not _is_safe_path(DOWNLOADS_DIR, filepath) or not filepath.exists():
        return JSONResponse({"ok": False, "error": "file not found after download"}, status_code=500)

    filename = filepath.name
    # 提供可通过 HTTP 下载的地址
    file_url = f"/files/{filename}"
    return JSONResponse({"ok": True, "filename": filename, "fileUrl": file_url})
async def download_sse(request: Request) -> Response:
    """Server-Sent Events: 实时推送下载进度，结束后返回可下载链接。\n
    GET /download_sse?url=<encoded_url>
    """
    url = request.query_params.get("url")
    if not url:
        return JSONResponse({"ok": False, "error": "missing url"}, status_code=400)

    async def event_generator():
        queue: asyncio.Queue = asyncio.Queue()
        video_id_holder = {"id": None}

        def hook(d: dict) -> None:
            try:
                payload: dict = {"type": d.get("status")}
                info = d.get("info_dict") or {}
                if not video_id_holder["id"]:
                    video_id_holder["id"] = info.get("id")

                if d.get("status") == "downloading":
                    total = d.get("total_bytes") or d.get("total_bytes_estimate")
                    downloaded = d.get("downloaded_bytes", 0)
                    percent = (downloaded / total) if total else None
                    payload.update(
                        {
                            "stage": "downloading",
                            "filename": d.get("filename"),
                            "downloaded": downloaded,
                            "total": total,
                            "percent": percent,
                            "speed": d.get("speed"),
                            "eta": d.get("eta"),
                            "frag_curr": d.get("fragment_index"),
                            "frag_total": d.get("fragment_count"),
                        }
                    )
                elif d.get("status") == "finished":
                    payload.update(
                        {
                            "stage": "finished",
                            "filename": d.get("filename"),
                        }
                    )
                else:
                    payload.update({"stage": d.get("status")})
                queue.put_nowait(payload)
            except Exception as e:
                queue.put_nowait({"type": "error", "error": str(e)})

        def find_ffmpeg_dir() -> Optional[str]:
            # 1) 环境变量显式指定
            for key in ("FFMPEG_DIR", "FFMPEG_LOCATION"):
                val = os.environ.get(key)
                if val:
                    p = Path(val)
                    if p.is_dir():
                        return str(p)
                    if p.is_file():
                        return str(p.parent)
            # 2) 可执行路径
            exe = shutil.which("ffmpeg") or shutil.which("ffmpeg.exe")
            if exe:
                return str(Path(exe).parent)
            # 3) 常见安装位置（Windows）
            candidates = [
                Path(os.environ.get("ProgramFiles", "")) / "ffmpeg" / "bin",
                Path(os.environ.get("ProgramFiles(x86)", "")) / "ffmpeg" / "bin",
                Path("C:/ffmpeg/bin"),
                Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft/WindowsApps",
            ]
            for c in candidates:
                if (c / "ffmpeg.exe").exists() or (c / "ffmpeg").exists():
                    return str(c)
            return None

        def run_blocking():
            import yt_dlp
            outtmpl = str(DOWNLOADS_DIR / "%(title)s-%(id)s.%(ext)s")
            # 定位 ffmpeg 可执行文件，传给 yt-dlp，避免 PATH 问题
            ffmpeg_dir = find_ffmpeg_dir()
            ydl_opts = {
                "format": "bv*+ba/best",
                "merge_output_format": "mp4",
                "outtmpl": outtmpl,
                "quiet": True,
                "no_warnings": True,
                "noplaylist": True,
                "progress_hooks": [hook],
                "prefer_ffmpeg": True,
            }
            if ffmpeg_dir:
                ydl_opts["ffmpeg_location"] = ffmpeg_dir
            error_msg = None
            try:
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    ydl.extract_info(url, download=True)
            except Exception as e:  # noqa: BLE001
                error_msg = str(e)
            finally:
                # 结束，查找最终文件
                final_file = None
                vid = video_id_holder["id"]
                if vid:
                    mp4_candidates = sorted(
                        DOWNLOADS_DIR.glob(f"*-{vid}.mp4"),
                        key=lambda p: p.stat().st_mtime,
                        reverse=True,
                    )
                    other_candidates = sorted(
                        DOWNLOADS_DIR.glob(f"*-{vid}.*"),
                        key=lambda p: p.stat().st_mtime,
                        reverse=True,
                    )
                    if mp4_candidates:
                        final_file = mp4_candidates[0]
                    elif other_candidates:
                        final_file = other_candidates[0]
                if final_file and final_file.exists():
                    queue.put_nowait(
                        {
                            "type": "done",
                            "ok": True,
                            "filename": final_file.name,
                            "fileUrl": f"/files/{final_file.name}",
                        }
                    )
                else:
                    queue.put_nowait({"type": "done", "ok": False, "error": error_msg or "no file"})

        loop = asyncio.get_event_loop()
        loop.run_in_executor(None, run_blocking)

        while True:
            msg = await queue.get()
            yield {"event": "message", "data": json.dumps(msg)}
            if msg.get("type") == "done":
                break

    # 增加心跳，避免某些环境下连接被提前回收
    return EventSourceResponse(event_generator(), ping=15)


async def serve_file(request: Request) -> Response:
    name = request.query_params.get("name")
    if not name:
        return JSONResponse({"ok": False, "error": "missing name"}, status_code=400)
    safe_name = os.path.basename(name)
    target = (DOWNLOADS_DIR / safe_name).resolve()
    if not _is_safe_path(DOWNLOADS_DIR, target) or not target.exists():
        return JSONResponse({"ok": False, "error": "file not found"}, status_code=404)
    # 强制下载
    return FileResponse(
        target,
        media_type="application/octet-stream",
        filename=safe_name,
    )


routes = [
    Route("/health", health, methods=["GET"]),
    Route("/download", download, methods=["POST"]),
    Route("/download_sse", download_sse, methods=["GET"]),
    Route("/file", serve_file, methods=["GET"]),
    Mount("/files", app=StaticFiles(directory=str(DOWNLOADS_DIR), html=False), name="static-files"),
]

app = Starlette(debug=False, routes=routes)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"]
)


if __name__ == "__main__":
    # 直接运行: python server.py
    import uvicorn

    uvicorn.run("server:app", host="127.0.0.1", port=8787, reload=False)


