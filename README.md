# YouTube 跳广告 + 一键下载（含进度）

## 项目简介

一个用于 YouTube 网页端自动跳过广告并一键下载当前视频（含进度展示、自动合并音视频）的方案：

- 浏览器端（Tampermonkey 用户脚本）：自动跳过广告，在视频页注入“下载视频”按钮，显示实时下载进度（百分比、速度、剩余秒数取整）。
- 本地后端（Starlette + yt-dlp + ffmpeg）：拉取视频与音频并合并为 MP4，通过 SSE 推送进度。

## 目录结构

- `server.py`：后端服务（SSE 进度、下载与合并、静态文件提供）
- `skip.js`：Tampermonkey 用户脚本（自动跳广告、注入“下载视频”按钮、订阅进度）
- `requirements.txt`：Python 依赖

运行时生成/使用：

- `downloads/`：下载产物目录（容器中为 `/app/downloads`）

## 先决条件

- 已安装 ffmpeg（本地运行时需要）：
  - Windows（推荐）：`winget install Gyan.FFmpeg`
  - Linux（容器内已预装）

## 本地运行（不使用 Docker）

1. 创建并激活虚拟环境（可选）

1. 安装依赖

```powershell
python -m pip install -r requirements.txt
```

1. 启动服务

```powershell
python server.py
```

默认地址：`http://127.0.0.1:8787`，健康检查：`/health`

1. 浏览器端

- 安装 Tampermonkey 扩展
- 新建脚本，将仓库中的 `skip.js` 粘贴保存
- 打开任意 YouTube 视频页：
  - 自动跳过广告，按钮显示“下载视频”
  - 点击后将显示“下载中 X% · Y MB/s 剩余 Zs”，合并完成自动保存

## 使用 Docker 运行

1. 构建镜像

```bash
docker build -t yt-downloader:latest .
```

1. 运行容器（映射下载目录与端口）

```bash
docker run --name yt-downloader \
  -p 8787:8787 \
  -v $(pwd)/downloads:/app/downloads \
  -d yt-downloader:latest
```

- 服务地址：`http://127.0.0.1:8787`
- 下载文件保存在宿主机 `./downloads` 目录

1. 浏览器端同上（Tampermonkey 安装 `skip.js`），无需本机 ffmpeg

## 常见问题

- 提示“本地下载服务未运行”
  - 确认 `http://127.0.0.1:8787/health` 返回 `ok`
  - 若端口占用，更改端口并同步修改 `skip.js` 中的 `SERVER`
- 显示“ffmpeg is not installed”
  - Docker 下已预装；本地运行请安装 ffmpeg 并确保可执行路径可被识别
- 进度连接中断
  - 已内置 SSE 心跳与重试；检查浏览器扩展/代理是否拦截 SSE

## 许可

仅供学习与个人研究使用，请遵循目标站点服务条款与当地法律法规。
