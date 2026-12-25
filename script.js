'use strict';

// --- 常量与默认配置 ---
const STORAGE_KEY_CHATS = 'wings_vision_v25';
const STORAGE_KEY_SETTINGS = 'wings_settings_v1';
const STORAGE_KEY_THEME = 'wings_theme_v1';
const LEGACY_GREETING_TEXT = '你好！我是 **WingsGPT**。请问今天有什么可以帮你的吗？🍃';
const MAX_TEXT_FILE_BYTES = 500 * 1024; // 500 KB
const MAX_IMAGE_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
const IMAGE_MAX_DIMENSION = 1280;
const IMAGE_QUALITY = 0.82;

const DEFAULT_SETTINGS = {
    apiKey: '',
    baseUrl: 'https://api.gptsapi.net/v1/chat/completions',
    model: 'gemini-2.5-flash',
    systemPrompt: '',
    maxContext: 20
};

const QUICK_PROMPTS = [
    {
        code: '01',
        title: '编写并解释代码',
        desc: '生成带立即执行与取消能力的防抖函数',
        prompt: '请用 JavaScript 写一个支持立即执行和取消功能的防抖（debounce）函数，并简明解释实现原理。'
    },
    {
        code: '02',
        title: '文本精简与结构化总结',
        desc: '提炼核心结论并梳理条理',
        prompt: '请你担任专业文字编辑，帮我把接下来发给你的内容精简润色，并提炼出 3-5 条核心结论。'
    },
    {
        code: '03',
        title: '拆解技术概念',
        desc: '说明 HTTPS 握手中非对称与对称加密的分工',
        prompt: '请用清晰准确的结构，解释 HTTPS 握手过程中的非对称加密与对称加密各自的作用。'
    },
    {
        code: '04',
        title: '分析附件与截图',
        desc: '说明当前支持的图片与代码文件阅读能力',
        prompt: '你好！请问你目前支持哪些文件和图片分析能力？我该如何配合你提高效率？'
    }
];

// --- 状态变量 ---
let settings = loadSettings();
let allChats = loadChats();
let currentChatId = null;
let pendingFile = null; // { name, type: 'image'|'text', content, sizeText }
let tempActionId = null;
let dragDepth = 0;

// 每个对话独立的流式任务状态: chatId -> { controller, messageId, hasFirstToken, rafId }
const activeStreams = new Map();

// --- 主题初始化（尽早应用，减少闪烁） ---
function applyTheme(theme) {
    const normalized = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', normalized);
    const btn = document.getElementById('theme-toggle-btn');
    if (btn) {
        btn.setAttribute('aria-pressed', String(normalized === 'dark'));
        btn.textContent = normalized === 'dark' ? '浅色' : '深色';
    }
}

function initTheme() {
    let saved = null;
    try {
        saved = localStorage.getItem(STORAGE_KEY_THEME);
    } catch (_) {
        saved = null;
    }
    applyTheme(saved === 'dark' ? 'dark' : 'light');
}

function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme');
    const next = current === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try {
        localStorage.setItem(STORAGE_KEY_THEME, next);
    } catch (_) {
        // ignore storage error
    }
    showToast(next === 'dark' ? '已切换至深色主题' : '已切换至浅色主题');
}

// 立即同步主题属性
initTheme();

// --- 工具函数 ---
function generateId(prefix = 'id') {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateDot(ts) {
    const d = new Date(ts || Date.now());
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}.${m}.${day}`;
}

function formatTimeHM(ts) {
    const d = new Date(ts || Date.now());
    const h = String(d.getHours()).padStart(2, '0');
    const m = String(d.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
}

function formatRecordNo(indexFromNewest, total) {
    const num = Math.max(1, total - indexFromNewest);
    return `No.${String(num).padStart(3, '0')}`;
}

function normalizeApiUrl(rawUrl) {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) return DEFAULT_SETTINGS.baseUrl;
    if (!/^https?:\/\//i.test(trimmed)) {
        throw new Error('接口地址必须以 http:// 或 https:// 开头');
    }

    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch (_) {
        throw new Error('接口地址格式无效，请检查后重试');
    }

    const clean = trimmed.replace(/\/+$/, '');
    const pathname = parsed.pathname.replace(/\/+$/, '');

    if (/\/chat\/completions$/i.test(pathname)) return clean;
    if (!pathname) return `${clean}/v1/chat/completions`;
    if (/\/(v\d+[a-z0-9-]*|openai|beta|api|compatible-mode)$/i.test(pathname)) {
        return `${clean}/chat/completions`;
    }
    return clean;
}

function showToast(message, duration = 2200) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
        toast.classList.add('is-leaving');
        setTimeout(() => toast.remove(), 180);
    }, duration);
}

async function copyText(text) {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch (_) {
        // fallback below
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
        ok = document.execCommand('copy');
    } catch (_) {
        ok = false;
    }
    ta.remove();
    return ok;
}

// --- Markdown & 安全渲染 ---
function initMarkdownAndSanitizer() {
    if (typeof marked !== 'undefined' && typeof marked.setOptions === 'function') {
        marked.setOptions({
            breaks: true,
            gfm: true
        });
    }
    if (typeof DOMPurify !== 'undefined' && typeof DOMPurify.addHook === 'function') {
        DOMPurify.addHook('afterSanitizeAttributes', (node) => {
            if (node.tagName === 'A') {
                node.setAttribute('target', '_blank');
                node.setAttribute('rel', 'noopener noreferrer');
            }
        });
    }
}

function renderSafeMarkdown(rawText) {
    const text = rawText || '';
    if (typeof marked !== 'undefined' && typeof DOMPurify !== 'undefined') {
        const html = marked.parse(text);
        return DOMPurify.sanitize(html, {
            USE_PROFILES: { html: true }
        });
    }
    return `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`;
}

function enhanceCodeBlocks(container) {
    if (!container) return;
    const pres = container.querySelectorAll('pre');
    pres.forEach((pre) => {
        if (pre.closest('.code-block-wrapper')) return;
        const codeEl = pre.querySelector('code');
        if (!codeEl) return;

        if (typeof hljs !== 'undefined' && !codeEl.dataset.highlighted) {
            try {
                hljs.highlightElement(codeEl);
            } catch (_) {
                // ignore unknown language
            }
        }

        const langMatch = (codeEl.className || '').match(/language-([a-zA-Z0-9_+-]+)/);
        const langName = langMatch ? langMatch[1] : 'CODE';

        const wrapper = document.createElement('div');
        wrapper.className = 'code-block-wrapper';

        const header = document.createElement('div');
        header.className = 'code-block-header';

        const langSpan = document.createElement('span');
        langSpan.className = 'code-lang-label';
        langSpan.textContent = langName;

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'ef-btn small copy-code-btn';
        copyBtn.textContent = '复制代码';
        copyBtn.addEventListener('click', async () => {
            const ok = await copyText(codeEl.textContent || '');
            if (ok) {
                copyBtn.textContent = '已复制';
                setTimeout(() => {
                    copyBtn.textContent = '复制代码';
                }, 1800);
            } else {
                showToast('复制失败，请手动选择文本');
            }
        });

        header.appendChild(langSpan);
        header.appendChild(copyBtn);

        pre.parentNode.insertBefore(wrapper, pre);
        wrapper.appendChild(header);
        wrapper.appendChild(pre);
    });
}

// --- 存储加载与迁移 ---
function loadSettings() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
        if (!raw) return { ...DEFAULT_SETTINGS };
        const parsed = JSON.parse(raw);
        return {
            apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
            baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl.trim() : DEFAULT_SETTINGS.baseUrl,
            model: typeof parsed.model === 'string' ? parsed.model.trim() : DEFAULT_SETTINGS.model,
            systemPrompt: typeof parsed.systemPrompt === 'string' ? parsed.systemPrompt : '',
            maxContext: clampContext(parsed.maxContext)
        };
    } catch (_) {
        return { ...DEFAULT_SETTINGS };
    }
}

function isApiConfigured() {
    return Boolean(settings.apiKey.trim() && settings.baseUrl.trim() && settings.model.trim());
}

function ensureApiConfigured() {
    if (isApiConfigured()) return true;
    showToast('请先在设置中填写 API Key、接口地址和模型名称');
    openSettingsModal(false);
    setTimeout(() => {
        if (!settings.apiKey.trim()) {
            document.getElementById('setting-api-key').focus();
        } else if (!settings.baseUrl.trim()) {
            document.getElementById('setting-base-url').focus();
        } else if (!settings.model.trim()) {
            document.getElementById('setting-model').focus();
        }
    }, 60);
    return false;
}

function clampContext(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return DEFAULT_SETTINGS.maxContext;
    return Math.min(100, Math.max(2, Math.round(n)));
}

function saveSettings() {
    try {
        localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
        return true;
    } catch (_) {
        showToast('保存设置失败，请检查浏览器存储空间');
        return false;
    }
}

function migrateMessage(rawMsg) {
    if (!rawMsg || typeof rawMsg !== 'object') return null;

    if (typeof rawMsg.text === 'string' && !('uiData' in rawMsg)) {
        return {
            id: rawMsg.id || generateId('msg'),
            role: rawMsg.role === 'user' ? 'user' : 'assistant',
            text: rawMsg.text,
            attachment: rawMsg.attachment || null,
            error: Boolean(rawMsg.error),
            aborted: Boolean(rawMsg.aborted),
            isLocalOnly: Boolean(rawMsg.isLocalOnly),
            createdAt: rawMsg.createdAt || Date.now()
        };
    }

    let text = '';
    let attachment = null;

    if (rawMsg.uiData && typeof rawMsg.uiData === 'object') {
        text = typeof rawMsg.uiData.text === 'string' ? rawMsg.uiData.text : '';
        if (rawMsg.uiData.attachment && rawMsg.uiData.attachment.content) {
            attachment = {
                name: String(rawMsg.uiData.attachment.name || '附件'),
                type: rawMsg.uiData.attachment.type === 'image' ? 'image' : 'text',
                content: String(rawMsg.uiData.attachment.content)
            };
        }
    } else if (typeof rawMsg.content === 'string') {
        text = rawMsg.content;
    } else if (Array.isArray(rawMsg.content)) {
        const textPart = rawMsg.content.find((p) => p && p.type === 'text');
        const imgPart = rawMsg.content.find((p) => p && p.type === 'image_url' && p.image_url?.url);
        text = textPart ? String(textPart.text || '') : '';
        if (imgPart) {
            attachment = {
                name: '图片附件',
                type: 'image',
                content: String(imgPart.image_url.url)
            };
        }
    }

    const isLegacyGreeting = rawMsg.role === 'assistant' && text.trim() === LEGACY_GREETING_TEXT;
    return {
        id: rawMsg.id || generateId('msg'),
        role: rawMsg.role === 'user' ? 'user' : 'assistant',
        text,
        attachment,
        error: false,
        aborted: false,
        isLocalOnly: isLegacyGreeting,
        createdAt: rawMsg.createdAt || Date.now()
    };
}

function loadChats() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY_CHATS);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];

        let migrated = false;
        const result = parsed
            .filter((c) => c && typeof c === 'object')
            .map((chat) => {
                const rawMessages = Array.isArray(chat.messages) ? chat.messages : [];
                const messages = rawMessages.map((m) => {
                    if ('uiData' in m || !('text' in m)) migrated = true;
                    return migrateMessage(m);
                }).filter(Boolean);

                const createdAt = chat.createdAt || (typeof chat.id === 'number' ? chat.id : Date.now());

                if (messages.length === 1 && messages[0].isLocalOnly) {
                    migrated = true;
                    return {
                        id: chat.id || Date.now(),
                        title: String(chat.title || '新对话'),
                        createdAt,
                        messages: []
                    };
                }

                return {
                    id: chat.id || Date.now(),
                    title: String(chat.title || '新对话'),
                    createdAt,
                    messages
                };
            });

        if (migrated) {
            try {
                localStorage.setItem(STORAGE_KEY_CHATS, JSON.stringify(result));
            } catch (_) {
                // ignore
            }
        }
        return result;
    } catch (_) {
        showToast('本地聊天记录损坏，已重置为空列表', 3200);
        return [];
    }
}

function saveToLocal() {
    try {
        localStorage.setItem(STORAGE_KEY_CHATS, JSON.stringify(allChats));
        updateStorageUsage();
        return true;
    } catch (e) {
        if (e && (e.name === 'QuotaExceededError' || e.code === 22)) {
            showToast('本地存储已达 5MB 上限，请导出并清理旧对话', 4200);
        } else {
            showToast('保存对话记录失败，请检查浏览器存储权限', 3200);
        }
        return false;
    }
}

function updateStorageUsage() {
    const modalEl = document.getElementById('storage-usage-text');
    const sideEl = document.getElementById('sidebar-storage-text');
    try {
        const chatStr = localStorage.getItem(STORAGE_KEY_CHATS) || '';
        const setStr = localStorage.getItem(STORAGE_KEY_SETTINGS) || '';
        const bytes = new Blob([chatStr, setStr]).size;
        const formatted = formatBytes(bytes);
        if (modalEl) modalEl.textContent = `已用约 ${formatted} / 5 MB`;
        if (sideEl) sideEl.textContent = `${formatted} / 5 MB`;
    } catch (_) {
        if (modalEl) modalEl.textContent = '无法读取';
        if (sideEl) sideEl.textContent = '--';
    }
}

// --- 顶部状态、会话信息条与设置弹窗 ---
function updateModelBadge() {
    const text = document.getElementById('model-badge-text');
    const state = document.getElementById('model-status-state');
    const configured = isApiConfigured();

    if (text) text.textContent = settings.model.trim() || '未选择模型';
    if (state) {
        state.textContent = configured ? '就绪' : '未配置';
        state.className = configured ? 'ef-state' : 'ef-state is-alert';
    }
}

function updateSessionBar() {
    const idx = allChats.findIndex((c) => c.id === currentChatId);
    const chat = idx >= 0 ? allChats[idx] : null;
    if (!chat) return;

    const noEl = document.getElementById('active-chat-no');
    const titleEl = document.getElementById('active-chat-title');
    const dateEl = document.getElementById('meta-date');
    const countEl = document.getElementById('meta-count');
    const ctxEl = document.getElementById('meta-context');

    if (noEl) noEl.textContent = formatRecordNo(idx, allChats.length);
    if (titleEl) titleEl.textContent = chat.title || '新对话';
    if (dateEl) dateEl.textContent = formatDateDot(chat.createdAt || chat.id);
    if (countEl) countEl.textContent = `${chat.messages.length} 条消息`;
    if (ctxEl) ctxEl.textContent = `上下文 ${clampContext(settings.maxContext)}`;
}

function setSettingsNotice(message = '') {
    const el = document.getElementById('settings-error-notice');
    if (!el) return;
    if (message) {
        el.textContent = message;
        el.hidden = false;
    } else {
        el.textContent = '';
        el.hidden = true;
    }
}

function openSettingsModal(focusKey = false) {
    setSettingsNotice('');
    const keyInput = document.getElementById('setting-api-key');
    const toggleBtn = document.getElementById('toggle-key-visibility');
    keyInput.value = settings.apiKey;
    keyInput.type = 'password';
    if (toggleBtn) toggleBtn.textContent = '显示';

    document.getElementById('setting-base-url').value = settings.baseUrl;
    document.getElementById('setting-model').value = settings.model;
    document.getElementById('setting-system-prompt').value = settings.systemPrompt;
    document.getElementById('setting-max-context').value = settings.maxContext;
    updateStorageUsage();

    openModal('settings-modal');
    if (focusKey) {
        setTimeout(() => keyInput.focus(), 60);
    }
}

function handleSaveSettings() {
    const apiKey = document.getElementById('setting-api-key').value.trim();
    const rawBaseUrl = document.getElementById('setting-base-url').value.trim();
    const model = document.getElementById('setting-model').value.trim();
    const systemPrompt = document.getElementById('setting-system-prompt').value.trim();
    const maxContext = clampContext(document.getElementById('setting-max-context').value);

    let normalizedUrl = '';
    if (rawBaseUrl) {
        try {
            normalizedUrl = normalizeApiUrl(rawBaseUrl);
        } catch (err) {
            setSettingsNotice(err.message);
            return;
        }
    }

    setSettingsNotice('');
    settings = {
        apiKey,
        baseUrl: normalizedUrl,
        model,
        systemPrompt,
        maxContext
    };

    if (saveSettings()) {
        updateModelBadge();
        updateSessionBar();
        closeModal('settings-modal');
        showToast(isApiConfigured() ? '设置已保存' : '设置已保存（尚有接口参数未填写）');

        const currentChat = getCurrentChat();
        if (currentChat && currentChat.messages.length === 0) {
            renderWelcomeScreen();
        }
    }
}

function handleResetSettings() {
    setSettingsNotice('');
    const maxContext = clampContext(document.getElementById('setting-max-context').value);

    document.getElementById('setting-api-key').value = '';
    document.getElementById('setting-base-url').value = '';
    document.getElementById('setting-model').value = '';
    document.getElementById('setting-system-prompt').value = '';

    settings = {
        apiKey: '',
        baseUrl: '',
        model: '',
        systemPrompt: '',
        maxContext
    };

    if (saveSettings()) {
        updateModelBadge();
        updateSessionBar();
        const currentChat = getCurrentChat();
        if (currentChat && currentChat.messages.length === 0) {
            renderWelcomeScreen();
        }
        showToast('已清空接口参数（已保留上下文条数）');
    }
}

// --- 数据导出 ---
function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportAllChatsJson() {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadFile(
        `wingsgpt-chats-${stamp}.json`,
        JSON.stringify(allChats, null, 2),
        'application/json;charset=utf-8'
    );
    showToast('已导出全部对话 JSON');
}

function exportCurrentChatMarkdown() {
    const chat = getCurrentChat();
    if (!chat || chat.messages.length === 0) {
        showToast('当前对话暂无内容可导出');
        return;
    }
    const lines = [`# ${chat.title}\n`];
    chat.messages.forEach((m) => {
        if (m.error) return;
        const roleLabel = m.role === 'user' ? '## 用户' : '## WingsGPT';
        lines.push(roleLabel);
        if (m.attachment) {
            lines.push(`> 附件：${m.attachment.name} (${m.attachment.type === 'image' ? '图片' : '文本'})`);
        }
        lines.push(`${m.text || ''}\n`);
    });
    const safeTitle = (chat.title || 'chat').replace(/[\\/:*?"<>|]/g, '_').slice(0, 30);
    downloadFile(`${safeTitle}.md`, lines.join('\n'), 'text/markdown;charset=utf-8');
    showToast('已导出当前对话 Markdown');
}

// --- 侧边栏与导航 ---
function toggleSidebar() {
    const sidebar = document.getElementById('sidebar');
    const body = document.getElementById('app-body');
    const overlay = document.getElementById('mobile-overlay');
    const isMobile = window.innerWidth <= 768;

    if (isMobile) {
        const willOpen = !sidebar.classList.contains('mobile-open');
        sidebar.classList.toggle('mobile-open', willOpen);
        overlay.classList.toggle('active', willOpen);
        body.classList.toggle('sidebar-collapsed', !willOpen);
    } else {
        sidebar.classList.toggle('collapsed');
        body.classList.toggle('sidebar-collapsed');
    }
}

// --- 文件处理与图片压缩 ---
function compressImageFile(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.onload = (ev) => {
            const rawDataUrl = ev.target.result;
            const img = new Image();
            img.onerror = () => reject(new Error('图片格式无效或已损坏'));
            img.onload = () => {
                let { width, height } = img;
                const needsResize = width > IMAGE_MAX_DIMENSION || height > IMAGE_MAX_DIMENSION;
                const needsCompress = file.size > 300 * 1024;

                if (!needsResize && !needsCompress) {
                    resolve({ dataUrl: rawDataUrl, byteEstimate: file.size });
                    return;
                }

                if (needsResize) {
                    const ratio = Math.min(IMAGE_MAX_DIMENSION / width, IMAGE_MAX_DIMENSION / height);
                    width = Math.round(width * ratio);
                    height = Math.round(height * ratio);
                }

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);

                let compressed = canvas.toDataURL('image/webp', IMAGE_QUALITY);
                if (!compressed.startsWith('data:image/webp')) {
                    compressed = canvas.toDataURL('image/jpeg', IMAGE_QUALITY);
                }
                const byteEstimate = Math.round((compressed.length * 3) / 4);
                resolve({ dataUrl: compressed, byteEstimate });
            };
            img.src = rawDataUrl;
        };
        reader.readAsDataURL(file);
    });
}

async function processUploadedFile(file) {
    if (!file) return;

    const isImg = file.type.startsWith('image/');
    if (isImg) {
        if (file.size > MAX_IMAGE_FILE_BYTES) {
            showToast(`图片超过 ${formatBytes(MAX_IMAGE_FILE_BYTES)} 上限，请选择更小的图片`);
            return;
        }
        try {
            const { dataUrl, byteEstimate } = await compressImageFile(file);
            pendingFile = {
                name: file.name || `screenshot-${Date.now()}.png`,
                type: 'image',
                content: dataUrl,
                sizeText: `IMAGE │ 约 ${formatBytes(byteEstimate)}`
            };
            renderPendingFilePreview();
        } catch (err) {
            showToast(err.message || '图片处理失败');
        }
    } else {
        if (file.size > MAX_TEXT_FILE_BYTES) {
            showToast(`文本文件超过 ${formatBytes(MAX_TEXT_FILE_BYTES)} 上限`);
            return;
        }
        const reader = new FileReader();
        reader.onerror = () => showToast('读取文本文件失败');
        reader.onload = (ev) => {
            pendingFile = {
                name: file.name,
                type: 'text',
                content: String(ev.target.result || ''),
                sizeText: `TEXT │ ${formatBytes(file.size)}`
            };
            renderPendingFilePreview();
        };
        reader.readAsText(file);
    }
}

function renderPendingFilePreview() {
    const statusBar = document.getElementById('file-status');
    const previewArea = document.getElementById('preview-media');
    const nameEl = document.getElementById('file-name-display');
    const subEl = document.getElementById('file-sub-display');

    if (!pendingFile) {
        statusBar.style.display = 'none';
        previewArea.innerHTML = '';
        return;
    }

    previewArea.innerHTML = '';
    if (pendingFile.type === 'image') {
        const img = document.createElement('img');
        img.src = pendingFile.content;
        img.alt = pendingFile.name;
        previewArea.appendChild(img);
    } else {
        previewArea.textContent = 'TXT';
    }

    nameEl.textContent = pendingFile.name;
    subEl.textContent = pendingFile.sizeText || '附件已就绪';
    statusBar.style.display = 'flex';
}

function clearPendingFile() {
    pendingFile = null;
    document.getElementById('file-status').style.display = 'none';
    document.getElementById('preview-media').innerHTML = '';
    document.getElementById('file-input').value = '';
}

// --- 输入框自适应高度 ---
function autoResizeTextarea() {
    const input = document.getElementById('user-input');
    input.style.height = '44px';
    const nextHeight = Math.min(Math.max(input.scrollHeight, 44), 168);
    input.style.height = `${nextHeight}px`;
    input.style.overflowY = input.scrollHeight > 168 ? 'auto' : 'hidden';
}

// --- 智能滚屏 ---
function isNearBottom(box, threshold = 80) {
    return box.scrollHeight - box.scrollTop - box.clientHeight <= threshold;
}

function scrollToBottom(force = false) {
    const box = document.getElementById('chat-box');
    if (force || isNearBottom(box)) {
        box.scrollTop = box.scrollHeight;
    }
    updateScrollBottomBtn();
}

function updateScrollBottomBtn() {
    const box = document.getElementById('chat-box');
    const btn = document.getElementById('scroll-bottom-btn');
    if (!box || !btn) return;
    const shouldShow = box.scrollHeight > box.clientHeight + 120 && !isNearBottom(box, 120);
    btn.classList.toggle('visible', shouldShow);
}

// --- API 消息组装与发送 ---
function getCurrentChat() {
    return allChats.find((c) => c.id === currentChatId) || null;
}

function buildApiMessages(chat, excludeMsgId = null) {
    const eligible = chat.messages.filter(
        (m) => m.id !== excludeMsgId && !m.error && !m.isLocalOnly && (m.text || m.attachment)
    );
    const maxCount = clampContext(settings.maxContext);
    const sliced = eligible.slice(-maxCount);
    const apiMessages = [];

    if (settings.systemPrompt.trim()) {
        apiMessages.push({
            role: 'system',
            content: settings.systemPrompt.trim()
        });
    }

    sliced.forEach((m) => {
        if (m.role === 'user' && m.attachment) {
            if (m.attachment.type === 'image') {
                apiMessages.push({
                    role: 'user',
                    content: [
                        { type: 'text', text: m.text || '分析图片' },
                        { type: 'image_url', image_url: { url: m.attachment.content } }
                    ]
                });
            } else {
                apiMessages.push({
                    role: 'user',
                    content: `${m.text || '分析文件'}\n\n[File: ${m.attachment.name}]\n${m.attachment.content}`
                });
            }
        } else {
            apiMessages.push({
                role: m.role,
                content: m.text || ''
            });
        }
    });

    return apiMessages;
}

function updateSendButtonState() {
    const btn = document.getElementById('send-btn');
    const isStreaming = activeStreams.has(currentChatId);
    if (isStreaming) {
        btn.textContent = '停止';
        btn.classList.remove('go');
        btn.classList.add('is-stopping');
        btn.setAttribute('aria-label', '停止生成');
    } else {
        btn.textContent = '发送';
        btn.classList.remove('is-stopping');
        btn.classList.add('go');
        btn.setAttribute('aria-label', '发送消息');
    }
}

function updateTypingIndicator() {
    const indicator = document.getElementById('typing-indicator');
    const stream = activeStreams.get(currentChatId);
    const show = Boolean(stream && !stream.hasFirstToken);
    indicator.classList.toggle('visible', show);
}

function stopCurrentStream() {
    const stream = activeStreams.get(currentChatId);
    if (stream && stream.controller) {
        stream.controller.abort();
    }
}

async function sendMsg(overrideText = null) {
    if (overrideText === null && activeStreams.has(currentChatId)) {
        stopCurrentStream();
        return;
    }

    if (!ensureApiConfigured()) {
        return;
    }

    const input = document.getElementById('user-input');
    const rawText = overrideText !== null ? String(overrideText).trim() : input.value.trim();
    const attachment = overrideText === null && pendingFile
        ? { name: pendingFile.name, type: pendingFile.type, content: pendingFile.content }
        : null;

    if (!rawText && !attachment) return;

    const chat = getCurrentChat();
    if (!chat) return;

    const text = rawText || (attachment.type === 'image' ? '请分析这张图片' : '请分析这个文件');
    if (chat.title === '新对话') {
        chat.title = text.slice(0, 20);
    }

    const userMsg = {
        id: generateId('msg'),
        role: 'user',
        text,
        attachment,
        error: false,
        aborted: false,
        createdAt: Date.now()
    };

    const box = document.getElementById('chat-box');
    const welcome = box.querySelector('.welcome-screen');
    if (welcome) welcome.remove();

    chat.messages.push(userMsg);
    saveToLocal();
    renderHistory();
    updateSessionBar();
    appendMessageRow(userMsg);
    scrollToBottom(true);

    if (overrideText === null) {
        input.value = '';
        autoResizeTextarea();
        clearPendingFile();
    }

    await streamAssistantReply(chat);
}

async function streamAssistantReply(chat) {
    const senderChatId = chat.id;
    const apiMessages = buildApiMessages(chat);

    const aiMsg = {
        id: generateId('msg'),
        role: 'assistant',
        text: '',
        attachment: null,
        error: false,
        aborted: false,
        createdAt: Date.now()
    };
    chat.messages.push(aiMsg);

    const controller = new AbortController();
    const streamState = {
        controller,
        messageId: aiMsg.id,
        hasFirstToken: false,
        rafId: null
    };
    activeStreams.set(senderChatId, streamState);

    if (currentChatId === senderChatId) {
        appendMessageRow(aiMsg, true);
        scrollToBottom(true);
        updateSendButtonState();
        updateTypingIndicator();
        updateSessionBar();
    }

    const scheduleRender = () => {
        if (streamState.rafId !== null) return;
        streamState.rafId = requestAnimationFrame(() => {
            streamState.rafId = null;
            if (currentChatId !== senderChatId) return;
            const box = document.getElementById('chat-box');
            const shouldStick = isNearBottom(box, 100);
            const contentEl = box.querySelector(`[data-msg-id="${aiMsg.id}"] .message-content`);
            if (contentEl) {
                contentEl.innerHTML = renderSafeMarkdown(aiMsg.text);
            }
            if (shouldStick) {
                box.scrollTop = box.scrollHeight;
            }
            updateScrollBottomBtn();
        });
    };

    const parseSseLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const data = trimmed.slice(5).trim();
        if (!data || data === '[DONE]') return;
        try {
            const parsed = JSON.parse(data);
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta.length > 0) {
                if (!streamState.hasFirstToken) {
                    streamState.hasFirstToken = true;
                    if (currentChatId === senderChatId) updateTypingIndicator();
                }
                aiMsg.text += delta;
                scheduleRender();
            }
        } catch (_) {
            // ignore heartbeat or partial non-json line
        }
    };

    try {
        const endpoint = normalizeApiUrl(settings.baseUrl);
        const resp = await fetch(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${settings.apiKey.trim()}`
            },
            body: JSON.stringify({
                model: settings.model || DEFAULT_SETTINGS.model,
                messages: apiMessages,
                stream: true
            }),
            signal: controller.signal
        });

        if (!resp.ok) {
            let detail = `HTTP ${resp.status}`;
            try {
                const errJson = await resp.json();
                if (errJson?.error?.message) {
                    detail = `${detail}：${errJson.error.message}`;
                }
            } catch (_) {
                const errText = await resp.text().catch(() => '');
                if (errText) detail = `${detail}：${errText.slice(0, 160)}`;
            }
            throw new Error(detail);
        }

        if (!resp.body) {
            throw new Error('接口未返回流式响应体');
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';
            for (const line of lines) {
                parseSseLine(line);
            }
        }

        buffer += decoder.decode();
        if (buffer.trim()) {
            parseSseLine(buffer);
        }

        if (!aiMsg.text.trim()) {
            throw new Error('模型返回了空内容，请检查模型名称或稍后重试');
        }
    } catch (err) {
        if (err && err.name === 'AbortError') {
            if (aiMsg.text.trim()) {
                aiMsg.aborted = true;
                showToast('已停止生成');
            } else {
                chat.messages = chat.messages.filter((m) => m.id !== aiMsg.id);
                if (currentChatId === senderChatId) {
                    const row = document.querySelector(`[data-msg-id="${aiMsg.id}"]`);
                    if (row) row.remove();
                }
                showToast('已取消请求');
            }
        } else {
            const reason = err?.message || '网络连接失败，请检查接口地址与网络状态';
            if (aiMsg.text.trim()) {
                aiMsg.aborted = true;
                showToast(`输出中断：${reason}`, 3600);
            } else {
                aiMsg.error = true;
                aiMsg.text = `请求失败：${reason}`;
            }
        }
    } finally {
        if (streamState.rafId !== null) {
            cancelAnimationFrame(streamState.rafId);
            streamState.rafId = null;
        }
        activeStreams.delete(senderChatId);
        saveToLocal();
        renderHistory();

        if (currentChatId === senderChatId) {
            finalizeMessageRow(aiMsg);
            updateSendButtonState();
            updateTypingIndicator();
            updateSessionBar();
            updateScrollBottomBtn();
        }
    }
}

// --- 消息重发与编辑 ---
async function regenerateFromMessage(msgId) {
    if (activeStreams.has(currentChatId)) {
        showToast('请先停止当前生成后再重试');
        return;
    }
    if (!ensureApiConfigured()) {
        return;
    }
    const chat = getCurrentChat();
    if (!chat) return;
    const idx = chat.messages.findIndex((m) => m.id === msgId);
    if (idx === -1) return;

    chat.messages = chat.messages.slice(0, idx);
    saveToLocal();
    loadChat(chat.id);
    await streamAssistantReply(chat);
}

function editUserMessage(msgId) {
    if (activeStreams.has(currentChatId)) {
        showToast('请先停止当前生成再编辑');
        return;
    }
    const chat = getCurrentChat();
    if (!chat) return;
    const idx = chat.messages.findIndex((m) => m.id === msgId);
    if (idx === -1) return;

    const target = chat.messages[idx];
    const input = document.getElementById('user-input');
    input.value = target.text || '';
    autoResizeTextarea();
    input.focus();

    if (target.attachment) {
        pendingFile = {
            name: target.attachment.name,
            type: target.attachment.type,
            content: target.attachment.content,
            sizeText: target.attachment.type === 'image' ? 'IMAGE │ 已恢复附件' : 'TEXT │ 已恢复附件'
        };
        renderPendingFilePreview();
    }

    chat.messages = chat.messages.slice(0, idx);
    saveToLocal();
    loadChat(chat.id);
    showToast('已载入输入框，修改后按 Enter 重发');
}

// --- UI 渲染 ---
function renderWelcomeScreen() {
    const box = document.getElementById('chat-box');
    box.innerHTML = '';

    const wrap = document.createElement('section');
    wrap.className = 'welcome-screen';

    const eyebrow = document.createElement('p');
    eyebrow.className = 'ef-eyebrow slash';
    eyebrow.textContent = 'WINGSGPT 2.0 / DIALOGUE';
    wrap.appendChild(eyebrow);

    const title = document.createElement('h2');
    title.className = 'welcome-title';
    title.textContent = '开始新的对话';
    wrap.appendChild(title);

    // 标题下方的三色条（全页仅两处之一）
    const tri = document.createElement('div');
    tri.className = 'ef-tri welcome-tri';
    tri.setAttribute('aria-hidden', 'true');
    tri.innerHTML = '<i></i><i></i><i></i>';
    wrap.appendChild(tri);

    const sub = document.createElement('p');
    sub.className = 'welcome-sub ef-read';
    const marker = document.createElement('span');
    marker.className = 'ef-marker';
    marker.textContent = '纯本地运行，密钥仅保存在当前浏览器';
    sub.appendChild(marker);
    sub.appendChild(document.createTextNode('。输入消息开始对话，也可以直接拖拽文件或按 Ctrl+V 粘贴截图进行分析。'));
    wrap.appendChild(sub);

    if (!isApiConfigured()) {
        const notice = document.createElement('div');
        notice.className = 'ef-notice welcome-notice';
        notice.setAttribute('data-flag', '未配置');

        const textWrap = document.createElement('span');
        textWrap.className = 'welcome-notice-text ef-read';
        textWrap.textContent = '尚未完成接口配置，请先在设置中填写 API Key、接口地址和模型名称。';

        const cfgBtn = document.createElement('button');
        cfgBtn.type = 'button';
        cfgBtn.className = 'ef-btn small go';
        cfgBtn.textContent = '立即配置';
        cfgBtn.addEventListener('click', () => openSettingsModal(true));

        notice.appendChild(textWrap);
        notice.appendChild(cfgBtn);
        wrap.appendChild(notice);
    }

    const head = document.createElement('div');
    head.className = 'quick-prompts-head';
    const headTitle = document.createElement('h2');
    headTitle.textContent = '常用示例';
    const headCount = document.createElement('span');
    headCount.className = 'ef-field';
    headCount.textContent = `${QUICK_PROMPTS.length} 项`;
    head.appendChild(headTitle);
    head.appendChild(headCount);
    wrap.appendChild(head);

    const list = document.createElement('ol');
    list.className = 'quick-prompt-list';
    QUICK_PROMPTS.forEach((item) => {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quick-prompt-row';

        const tag = document.createElement('span');
        tag.className = 'ef-tag';
        tag.textContent = `No.${item.code}`;

        const main = document.createElement('div');
        main.className = 'quick-prompt-main';
        const t = document.createElement('div');
        t.className = 'quick-prompt-title';
        t.textContent = item.title;
        const d = document.createElement('div');
        d.className = 'quick-prompt-desc';
        d.textContent = item.desc;
        main.appendChild(t);
        main.appendChild(d);

        const actionHint = document.createElement('span');
        actionHint.className = 'ef-field';
        actionHint.textContent = '发送';

        btn.appendChild(tag);
        btn.appendChild(main);
        btn.appendChild(actionHint);
        btn.addEventListener('click', () => sendMsg(item.prompt));

        li.appendChild(btn);
        list.appendChild(li);
    });

    wrap.appendChild(list);
    box.appendChild(wrap);
}

function buildMessageActions(msg, isStreaming = false) {
    const actions = document.createElement('div');
    actions.className = `message-actions${msg.error ? ' always-visible' : ''}`;
    if (isStreaming) return actions;

    if (msg.text && !msg.error) {
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'ef-btn small';
        copyBtn.textContent = '复制';
        copyBtn.addEventListener('click', async () => {
            const ok = await copyText(msg.text);
            if (ok) {
                copyBtn.textContent = '已复制';
                setTimeout(() => {
                    copyBtn.textContent = '复制';
                }, 1500);
            } else {
                showToast('复制失败');
            }
        });
        actions.appendChild(copyBtn);
    }

    if (msg.role === 'assistant' && !msg.isLocalOnly) {
        const regenBtn = document.createElement('button');
        regenBtn.type = 'button';
        regenBtn.className = `ef-btn small${msg.error ? ' go' : ''}`;
        regenBtn.textContent = msg.error ? '重试' : '重新生成';
        regenBtn.addEventListener('click', () => regenerateFromMessage(msg.id));
        actions.appendChild(regenBtn);
    }

    if (msg.role === 'user') {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'ef-btn small';
        editBtn.textContent = '编辑重发';
        editBtn.addEventListener('click', () => editUserMessage(msg.id));
        actions.appendChild(editBtn);
    }

    return actions;
}

function createMessageRowElement(msg, isStreaming = false) {
    const roleClass = msg.role === 'user' ? 'user' : 'ai';
    const row = document.createElement('article');
    row.className = `message-row ${roleClass}`;
    row.dataset.msgId = msg.id;

    // 元信息行：角色标签 + 时间戳 + 状态 + 操作按钮
    const meta = document.createElement('div');
    meta.className = 'message-meta';

    const metaLeft = document.createElement('div');
    metaLeft.className = 'message-meta-left';

    const roleTag = document.createElement('span');
    roleTag.className = msg.role === 'user' ? 'ef-chip' : 'ef-tag';
    roleTag.textContent = msg.role === 'user' ? 'USER' : 'WINGSGPT';
    metaLeft.appendChild(roleTag);

    const timeEl = document.createElement('span');
    timeEl.className = 'ef-field';
    timeEl.textContent = formatTimeHM(msg.createdAt);
    metaLeft.appendChild(timeEl);

    if (msg.aborted) {
        const st = document.createElement('span');
        st.className = 'ef-state is-draft';
        st.textContent = '已中止';
        metaLeft.appendChild(st);
    }

    meta.appendChild(metaLeft);
    meta.appendChild(buildMessageActions(msg, isStreaming));
    row.appendChild(meta);

    // 内容主体
    const body = document.createElement('div');
    body.className = 'message-body';

    if (msg.attachment) {
        if (msg.attachment.type === 'image') {
            const img = document.createElement('img');
            img.src = msg.attachment.content;
            img.alt = msg.attachment.name || '图片附件';
            img.className = 'message-attachment-img';
            img.addEventListener('click', () => {
                document.getElementById('lightbox-img').src = img.src;
                openModal('lightbox');
            });
            body.appendChild(img);
        } else {
            const attBtn = document.createElement('button');
            attBtn.type = 'button';
            attBtn.className = 'message-attachment-file';

            const tagSpan = document.createElement('span');
            tagSpan.className = 'attachment-file-tag';
            tagSpan.textContent = 'FILE';

            const nameSpan = document.createElement('span');
            nameSpan.className = 'attachment-file-name';
            nameSpan.textContent = msg.attachment.name || '文本附件';

            attBtn.appendChild(tagSpan);
            attBtn.appendChild(nameSpan);
            attBtn.addEventListener('click', () => {
                document.getElementById('text-viewer-title').textContent = msg.attachment.name || '文件预览';
                document.getElementById('text-viewer-body').textContent = msg.attachment.content || '';
                openModal('text-viewer');
            });
            body.appendChild(attBtn);
        }
    }

    if (msg.error) {
        const notice = document.createElement('p');
        notice.className = 'ef-notice ef-read';
        notice.setAttribute('data-flag', '出错');
        notice.textContent = msg.text;
        body.appendChild(notice);
    } else {
        const contentDiv = document.createElement('div');
        contentDiv.className = 'message-content';
        contentDiv.innerHTML = renderSafeMarkdown(msg.text || '');
        if (!isStreaming) {
            enhanceCodeBlocks(contentDiv);
        }
        body.appendChild(contentDiv);
    }

    row.appendChild(body);
    return row;
}

function appendMessageRow(msg, isStreaming = false) {
    const box = document.getElementById('chat-box');
    const row = createMessageRowElement(msg, isStreaming);
    box.appendChild(row);
    return row;
}

function finalizeMessageRow(msg) {
    const box = document.getElementById('chat-box');
    const oldRow = box.querySelector(`[data-msg-id="${msg.id}"]`);
    if (!oldRow) return;
    const shouldStick = isNearBottom(box, 100);
    const newRow = createMessageRowElement(msg, false);
    oldRow.replaceWith(newRow);
    if (shouldStick) {
        box.scrollTop = box.scrollHeight;
    }
}

// --- 对话管理 ---
function loadChat(id) {
    const chat = allChats.find((c) => c.id === id);
    if (!chat) return;
    currentChatId = id;

    const box = document.getElementById('chat-box');
    box.innerHTML = '';

    if (chat.messages.length === 0) {
        renderWelcomeScreen();
    } else {
        const activeStream = activeStreams.get(id);
        chat.messages.forEach((m) => {
            const isStreaming = Boolean(activeStream && activeStream.messageId === m.id);
            appendMessageRow(m, isStreaming);
        });
        scrollToBottom(true);
    }

    renderHistory();
    updateSessionBar();
    updateSendButtonState();
    updateTypingIndicator();
    updateScrollBottomBtn();

    if (window.innerWidth <= 768) {
        const sidebar = document.getElementById('sidebar');
        if (sidebar.classList.contains('mobile-open')) toggleSidebar();
    }
}

function createNewChat() {
    const now = Date.now();
    allChats.unshift({
        id: now,
        title: '新对话',
        createdAt: now,
        messages: []
    });
    saveToLocal();
    loadChat(now);
}

function renderHistory() {
    const list = document.getElementById('history-list');
    const countLabel = document.getElementById('session-count-label');
    list.innerHTML = '';

    if (countLabel) {
        countLabel.textContent = `共 ${allChats.length} 项`;
    }

    allChats.forEach((chat, index) => {
        const li = document.createElement('li');
        const isActive = chat.id === currentChatId;

        const row = document.createElement('div');
        row.className = `history-row${isActive ? ' active' : ''}`;
        row.setAttribute('tabindex', '0');
        row.setAttribute('role', 'button');
        row.setAttribute('aria-current', isActive ? 'page' : 'false');

        const top = document.createElement('div');
        top.className = 'history-row-top';

        const metaLeft = document.createElement('div');
        metaLeft.className = 'history-row-meta';

        const noTag = document.createElement('span');
        noTag.className = `ef-tag${isActive ? ' is-current' : ''}`;
        noTag.textContent = formatRecordNo(index, allChats.length);

        const dateField = document.createElement('span');
        dateField.className = 'ef-field';
        dateField.textContent = formatDateDot(chat.createdAt || chat.id).slice(5);

        metaLeft.appendChild(noTag);
        metaLeft.appendChild(dateField);

        const msgCount = document.createElement('span');
        msgCount.className = 'ef-field';
        msgCount.textContent = `${chat.messages.length} 条`;

        top.appendChild(metaLeft);
        top.appendChild(msgCount);

        const titleEl = document.createElement('div');
        titleEl.className = 'history-title';
        titleEl.textContent = chat.title || '新对话';
        titleEl.title = chat.title || '新对话';

        const actions = document.createElement('div');
        actions.className = 'history-row-actions';

        const renameBtn = document.createElement('button');
        renameBtn.type = 'button';
        renameBtn.className = 'ef-btn small';
        renameBtn.textContent = '重命名';
        renameBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openRenameModal(chat.id);
        });

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'ef-btn small danger';
        deleteBtn.textContent = '删除';
        deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openDeleteModal(chat.id);
        });

        actions.appendChild(renameBtn);
        actions.appendChild(deleteBtn);

        row.appendChild(top);
        row.appendChild(titleEl);
        row.appendChild(actions);

        row.addEventListener('click', () => loadChat(chat.id));
        row.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                loadChat(chat.id);
            }
        });

        li.appendChild(row);
        list.appendChild(li);
    });
}

// --- 模态框控制 ---
function openModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.add('active');
}

function closeModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.remove('active');
}

function closeTopActiveModal() {
    const modals = Array.from(document.querySelectorAll('.modal-overlay.active'));
    if (modals.length > 0) {
        modals[modals.length - 1].classList.remove('active');
    }
}

function openRenameModal(id) {
    const chat = allChats.find((c) => c.id === id);
    if (!chat) return;
    tempActionId = id;
    const input = document.getElementById('rename-input');
    input.value = chat.title;
    openModal('rename-modal');
    setTimeout(() => {
        input.focus();
        input.select();
    }, 50);
}

function confirmRename() {
    const val = document.getElementById('rename-input').value.trim();
    const chat = allChats.find((c) => c.id === tempActionId);
    if (val && chat) {
        chat.title = val;
        saveToLocal();
        renderHistory();
        updateSessionBar();
        showToast('已更新会话标题');
    }
    closeModal('rename-modal');
}

function openDeleteModal(id) {
    tempActionId = id;
    openModal('delete-modal');
}

function confirmDelete() {
    const stream = activeStreams.get(tempActionId);
    if (stream && stream.controller) {
        stream.controller.abort();
    }

    allChats = allChats.filter((c) => c.id !== tempActionId);
    saveToLocal();

    if (currentChatId === tempActionId) {
        if (allChats.length > 0) {
            loadChat(allChats[0].id);
        } else {
            createNewChat();
        }
    } else {
        renderHistory();
        updateSessionBar();
    }
    closeModal('delete-modal');
    showToast('已删除对话');
}

function confirmClearAllChats() {
    activeStreams.forEach((s) => s.controller?.abort());
    activeStreams.clear();
    allChats = [];
    saveToLocal();
    closeModal('clear-all-modal');
    closeModal('settings-modal');
    createNewChat();
    showToast('已清空所有历史对话');
}

// --- 事件绑定 ---
function bindEvents() {
    document.getElementById('sidebar-toggle').addEventListener('click', toggleSidebar);
    document.getElementById('mobile-overlay').addEventListener('click', toggleSidebar);
    document.getElementById('new-chat-btn').addEventListener('click', createNewChat);
    document.getElementById('theme-toggle-btn').addEventListener('click', toggleTheme);
    document.getElementById('settings-btn').addEventListener('click', () => openSettingsModal(false));
    document.getElementById('sidebar-settings-btn').addEventListener('click', () => openSettingsModal(false));
    document.getElementById('model-badge').addEventListener('click', () => openSettingsModal(!settings.apiKey.trim()));

    const userInput = document.getElementById('user-input');
    userInput.addEventListener('input', autoResizeTextarea);
    userInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            sendMsg();
        }
    });

    userInput.addEventListener('paste', (e) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (const item of items) {
            if (item.type && item.type.startsWith('image/')) {
                const file = item.getAsFile();
                if (file) {
                    e.preventDefault();
                    processUploadedFile(file);
                    showToast('已从剪贴板读取图片');
                    break;
                }
            }
        }
    });

    document.getElementById('send-btn').addEventListener('click', () => sendMsg());
    document.getElementById('upload-btn').addEventListener('click', () => {
        document.getElementById('file-input').click();
    });
    document.getElementById('file-input').addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (file) processUploadedFile(file);
    });
    document.getElementById('clear-file-btn').addEventListener('click', clearPendingFile);

    const chatContainer = document.getElementById('chat-container');
    const dropOverlay = document.getElementById('drop-overlay');
    chatContainer.addEventListener('dragenter', (e) => {
        e.preventDefault();
        dragDepth += 1;
        dropOverlay.classList.add('active');
    });
    chatContainer.addEventListener('dragover', (e) => {
        e.preventDefault();
    });
    chatContainer.addEventListener('dragleave', (e) => {
        e.preventDefault();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) dropOverlay.classList.remove('active');
    });
    chatContainer.addEventListener('drop', (e) => {
        e.preventDefault();
        dragDepth = 0;
        dropOverlay.classList.remove('active');
        const file = e.dataTransfer?.files?.[0];
        if (file) processUploadedFile(file);
    });

    document.getElementById('chat-box').addEventListener('scroll', updateScrollBottomBtn);
    document.getElementById('scroll-bottom-btn').addEventListener('click', () => scrollToBottom(true));

    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                overlay.classList.remove('active');
            }
        });
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeTopActiveModal();
        }
    });

    document.getElementById('lightbox-close').addEventListener('click', () => closeModal('lightbox'));
    document.getElementById('text-viewer-close').addEventListener('click', () => closeModal('text-viewer'));
    document.getElementById('text-viewer-copy').addEventListener('click', async () => {
        const text = document.getElementById('text-viewer-body').textContent || '';
        const ok = await copyText(text);
        showToast(ok ? '已复制文件内容' : '复制失败');
    });

    document.getElementById('rename-cancel').addEventListener('click', () => closeModal('rename-modal'));
    document.getElementById('rename-confirm').addEventListener('click', confirmRename);
    document.getElementById('rename-input').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            confirmRename();
        }
    });

    document.getElementById('delete-cancel').addEventListener('click', () => closeModal('delete-modal'));
    document.getElementById('delete-confirm').addEventListener('click', confirmDelete);
    document.getElementById('clear-all-cancel').addEventListener('click', () => closeModal('clear-all-modal'));
    document.getElementById('clear-all-confirm').addEventListener('click', confirmClearAllChats);

    document.getElementById('settings-close').addEventListener('click', () => closeModal('settings-modal'));
    document.getElementById('settings-cancel').addEventListener('click', () => closeModal('settings-modal'));
    document.getElementById('settings-save').addEventListener('click', handleSaveSettings);
    document.getElementById('reset-settings-btn').addEventListener('click', handleResetSettings);
    document.getElementById('export-json-btn').addEventListener('click', exportAllChatsJson);
    document.getElementById('export-md-btn').addEventListener('click', exportCurrentChatMarkdown);
    document.getElementById('clear-all-btn').addEventListener('click', () => openModal('clear-all-modal'));

    document.getElementById('toggle-key-visibility').addEventListener('click', () => {
        const input = document.getElementById('setting-api-key');
        const btn = document.getElementById('toggle-key-visibility');
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.textContent = show ? '隐藏' : '显示';
    });
}

// --- 初始化入口 ---
document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initMarkdownAndSanitizer();
    bindEvents();
    updateModelBadge();
    updateStorageUsage();

    if (allChats.length > 0) {
        loadChat(allChats[0].id);
    } else {
        createNewChat();
    }
});
