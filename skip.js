// ==UserScript==
// @name         YouTube Auto Skip Ads + Downloader (Web + m.)
// @namespace    local.yt.autoskip
// @version      2.1.0
// @description  自动跳过广告且插入“下载视频”按钮，调用本地服务下载（支持 www 与 m.youtube.com）
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @connect      localhost
// ==/UserScript==

(() => {
    'use strict';
  
    const state = {
      volumeBackup: null,
      rateBackup: null,
      mode: 'normal', // 'normal' | 'ad'
    };
  
    const qsa = (sel) => Array.from(document.querySelectorAll(sel));
    const isVisible = (el) => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
      // offsetParent 为 null 可能因 position:fixed/absolute，改用宽高兜底
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const anyVisible = (selector) => qsa(selector).some(isVisible);
    const clickAll = (selectors) => {
      selectors.forEach(sel => qsa(sel).forEach(btn => {
        if (btn && typeof btn.click === 'function' && isVisible(btn)) btn.click();
      }));
    };
    const getVideo = () => document.querySelector('video.html5-main-video, #movie_player video, ytm-player video, video');
  
    // 更稳的广告判定：优先看播放器容器的 ad-showing，其次看可见的广告相关节点
    const isAdShowing = () => {
      const player = document.querySelector('#movie_player, .html5-video-player, ytm-player');
      const playerHasAdClass = !!(player && player.classList.contains('ad-showing'));
  
      const hasVisibleAdUI =
        anyVisible('.ytp-ad-player-overlay') ||
        anyVisible('.ytp-ad-module') ||
        anyVisible('.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button');
  
      return playerHasAdClass || hasVisibleAdUI;
    };
  
    const enterAdMode = (v) => {
      if (state.mode === 'ad') return;
      if (state.volumeBackup === null) state.volumeBackup = v.muted ? 'muted' : v.volume;
      if (state.rateBackup === null) state.rateBackup = v.playbackRate;
      v.muted = true;
      try { v.playbackRate = 16; } catch (_) {}
      state.mode = 'ad';
    };
  
    const exitAdMode = (v) => {
      if (state.mode !== 'ad') return;
      if (state.volumeBackup !== null) {
        if (state.volumeBackup === 'muted') v.muted = false;
        else v.volume = Math.min(1, Math.max(0, Number(state.volumeBackup)));
        state.volumeBackup = null;
      }
      if (state.rateBackup !== null) {
        v.playbackRate = Number(state.rateBackup) || 1;
        state.rateBackup = null;
      }
      state.mode = 'normal';
    };
  
    const clickSkipButtonsAggressively = () => {
      // 广覆盖选择器 + 文本命中兜底
      const selectors = [
        '.ytp-ad-skip-button',
        '.ytp-ad-skip-button-modern',
        '.ytp-ad-skip-button-container button',
        '.ytp-skip-ad-button',
        '.videoAdUiSkipButton',
        'button[aria-label*="Skip"]',
        'button[aria-label*="跳过"]',
      ];
      clickAll(selectors);
      // 处理仅出现文字节点的情况：找到文字再点最近的 button
      qsa('.ytp-ad-skip-button-text, .ytp-ad-button-text, .ytp-ad-preview-container span').forEach(node => {
        const text = (node.textContent || '').trim();
        if (!text) return;
        const matched = /跳过|Skip/i.test(text);
        if (!matched) return;
        const btn = node.closest('button') || node.parentElement;
        if (btn && typeof btn.click === 'function') btn.click();
      });
    };

    const handleAd = () => {
      // 关闭浮层/贴片
      clickAll([
        '.ytp-ad-overlay-close-button',
        '.ytp-ad-overlay-close-button-icon',
        '.ytp-ad-image-overlay-close-button',
        '.ytp-ad-overlay-close-container button',
      ]);
      // 高频次尝试点击“跳过广告”按钮，确保在按钮出现的瞬间也能点到
      for (let i = 0; i < 3; i++) {
        clickSkipButtonsAggressively();
      }
    };

    // 在非广告时的兜底恢复：若仍是高倍速或被静音，则强制恢复
    const normalizePlaybackIfNeeded = (v) => {
      if (!v) return;
      if (!isAdShowing()) {
        if (v.playbackRate && v.playbackRate > 2) {
          v.playbackRate = Number(state.rateBackup ?? 1) || 1;
        }
        if (v.muted && state.volumeBackup !== 'muted') {
          v.muted = false;
        }
      }
    };

    // 绑定到当前 video 的事件，在切换/跳过后触发恢复
    let lastVideo = null;
    const bindVideoEvents = () => {
      const v = getVideo();
      if (!v || v === lastVideo) return;
      lastVideo = v;
      const onMaybeRestore = () => {
        if (!isAdShowing()) {
          exitAdMode(v);
          normalizePlaybackIfNeeded(v);
        }
      };
      ['loadeddata', 'play', 'playing', 'ratechange', 'volumechange', 'timeupdate'].forEach(evt => {
        v.addEventListener(evt, onMaybeRestore, { passive: true });
      });
    };
  
    // ========== Downloader UI ==========
    const SERVER = 'http://127.0.0.1:8787';

    const pingServer = () => new Promise((resolve) => {
      try {
        GM_xmlhttpRequest({
          method: 'GET',
          url: `${SERVER}/health` ,
          timeout: 3000,
          onload: (res) => resolve(res && res.status === 200),
          onerror: () => resolve(false),
          ontimeout: () => resolve(false)
        });
      } catch (_) { resolve(false); }
    });

    const toast = (text) => {
      const el = document.createElement('div');
      el.textContent = text;
      el.style.cssText = 'position:fixed;right:16px;bottom:72px;z-index:2147483647;background:#222;color:#fff;padding:8px 12px;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.4);font-size:12px;opacity:.95';
      document.body.appendChild(el);
      setTimeout(()=> el.remove(), 2000);
    };
    const SELECTORS = {
      desktopButtonsRight: '#top-level-buttons-computed',
      desktopAboveFold: '#below',
      mobileActions: 'ytm-menu-renderer .menu-container, ytm-engagement-panel-section-list-renderer',
    };

    const createBtn = (text) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.style.cssText = [
        'cursor:pointer', 'padding:6px 10px', 'margin:0 6px', 'border-radius:6px',
        'border:1px solid #3ea6ff', 'background:#0f0f0f', 'color:#3ea6ff', 'font-size:12px'
      ].join(';');
      b.onmouseenter = () => b.style.background = '#1a1a1a';
      b.onmouseleave = () => b.style.background = '#0f0f0f';
      return b;
    };

    const currentUrl = () => location.href;
    const getWatchUrl = () => {
      // 1) 从 Polymer 容器读取 video-id（最稳）
      const flexy = document.querySelector('ytd-watch-flexy');
      const vidFromAttr = flexy && (flexy.getAttribute('video-id') || flexy.__data?.playerResponse?.videoDetails?.videoId);
      if (vidFromAttr) return `https://www.youtube.com/watch?v=${vidFromAttr}`;
      // 2) shorts 形式
      try {
        const u = new URL(location.href);
        if (u.pathname.startsWith('/shorts/')) {
          const id = u.pathname.split('/')[2];
          if (id) return `https://www.youtube.com/watch?v=${id}`;
        }
        const v = u.searchParams.get('v');
        if (v) return `https://www.youtube.com/watch?v=${v}`;
      } catch(_){ }
      // 3) canonical 链接
      const a = document.querySelector('link[rel="canonical"]');
      if (a && a.href) return a.href;
      return location.href;
    };

    const injectButtonIfNeeded = () => {
      const id = 'tamper-ytdl-btn';
      if (document.getElementById(id)) return;

      const containers = [
        // 桌面常见区域
        '#top-level-buttons-computed',
        '#below #title',
        'ytd-watch-metadata #menu #top-level-buttons-computed',
        'ytd-watch-metadata #owner #top-row',
        // 移动端
        'ytm-menu-renderer .menu-container',
        'ytm-engagement-panel-section-list-renderer',
      ];
      let container = null;
      for (const sel of containers) {
        const el = document.querySelector(sel);
        if (el) { container = el; break; }
      }

      const btn = createBtn('下载视频');
      btn.id = id;
      btn.addEventListener('click', async () => {
        try {
          // 健康检查（使用 GM_xmlhttpRequest 绕过 CSP）；失败也继续尝试 SSE
          const ok = await pingServer();
          if (!ok) toast('未检测到本地服务，尝试连接中...');
        } catch (_) { /* 忽略 */ }
        btn.disabled = true; btn.textContent = '准备下载...';
        try {
          // 使用 SSE 拉取进度
          const url = new URL(`${SERVER}/download_sse`);
          url.searchParams.set('url', getWatchUrl());
          // 为兼容某些浏览器/SSE代理，禁用缓存并在断线时重试
          const es = new EventSource(url.toString(), { withCredentials: false });
          let retryTimer = null;
          let finalLink = null;
          let lastStage = '';
          const update = (text) => { btn.textContent = text; };
          es.onmessage = (ev) => {
            try {
              const msg = JSON.parse(ev.data || '{}');
              if (msg.type === 'message' || !msg.type) {
                // ignore
              }
              const stage = msg.stage || msg.type;
              if (stage && stage !== lastStage) lastStage = stage;
              if (stage === 'downloading') {
                const pct = msg.percent != null ? Math.round(msg.percent * 100) : null;
                const speed = msg.speed ? `${(msg.speed/1024/1024).toFixed(2)} MB/s` : '';
                const etaSec = msg.eta != null ? Math.round(Number(msg.eta)) : null;
                const eta = etaSec != null ? ` 剩余 ${etaSec}s` : '';
                update(`下载中${pct!=null?` ${pct}%`:''}${speed?` · ${speed}`:''}${eta}`);
              } else if (stage === 'finished') {
                update('合并音视频中...');
              }
              if (msg.type === 'done') {
                es.close();
                if (msg.ok) {
                  finalLink = `${SERVER}${msg.fileUrl}`;
                  update('下载完成，点击保存');
                  const a = document.createElement('a');
                  a.href = finalLink;
                  a.download = msg.filename || 'video.mp4';
                  a.click();
                  setTimeout(() => { btn.textContent = '下载视频'; btn.disabled = false; }, 2000);
                } else {
                  update('下载失败');
                  setTimeout(() => { btn.textContent = '下载视频'; btn.disabled = false; }, 2000);
                }
              }
            } catch (e) {
              console.error(e);
            }
          };
          es.onerror = (e) => {
            console.error('SSE error', e);
            es.close();
            if (!finalLink) {
              update('连接中断，重试中...');
              clearTimeout(retryTimer);
              retryTimer = setTimeout(() => btn.click(), 1500);
            } else {
              update('进度连接中断');
              setTimeout(() => { btn.textContent = '下载视频'; btn.disabled = false; }, 2000);
            }
          };
        } catch (err) {
          console.error(err);
          btn.textContent = '下载失败';
          setTimeout(() => { btn.textContent = '下载视频'; btn.disabled = false; }, 2000);
        }
      });

      if (container) {
        // 放入右侧按钮区或下方操作区
        const target = container.querySelector('#top-level-buttons-computed') || container;
        target.appendChild(btn);
      } else {
        // 强力兜底：悬浮按钮，确保一定可见
        btn.style.cssText += ';position:fixed;right:16px;bottom:16px;z-index:2147483647;background:#0b5;'+
          'border:1px solid #0b5;color:#fff;padding:10px 12px;font-weight:600;box-shadow:0 2px 6px rgba(0,0,0,.35)';
        document.body.appendChild(btn);
      }
    };

    const tick = () => {
      const v = getVideo();
      if (!v) return;
  
      if (isAdShowing()) {
        enterAdMode(v);
        handleAd();
      } else {
        // 避免粘连：只要检测不到广告标记就立刻恢复
        exitAdMode(v);
        normalizePlaybackIfNeeded(v);
      }

      injectButtonIfNeeded();
      bindVideoEvents();
    };
  
    // 定时巡检 + DOM 变更监听（更快响应）
    setInterval(tick, 300);
    const mo = new MutationObserver(tick);
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'aria-label'] });
    document.addEventListener('visibilitychange', tick, { passive: true });
    tick();
  })();