// Default settings
const DEFAULT_SETTINGS = {
    isEnabled: false,
    targetLanguage: 'fa',
    fontSize: 24
};

let settings = { ...DEFAULT_SETTINGS };
const CACHE_KEY = 'translation_cache';
let translationCache = {};
let normalizedCache = {};
let currentTranslation = '';
let currentOriginalText = '';
let currentSentence = '';  // Track to prevent duplicate updates
let observer = null;
let allParagraphs = [];
let backgroundPrefetchStarted = false;
let scanInterval = null;

// Normalize text for matching
function normalizeText(text) {
    return text
        .toLowerCase()
        .replace(/[\s\n\r\t]+/g, ' ')
        .replace(/[""''`]/g, '')
        .replace(/[—–-]/g, ' ')
        .replace(/[.,!?;:]/g, '')
        .trim();
}

// Load cache and settings
async function init() {
    // Load settings
    const result = await chrome.storage.local.get(['settings']);
    if (result.settings) {
        settings = { ...DEFAULT_SETTINGS, ...result.settings };
    }
    
    // Load cache
    try {
        const cacheResult = await chrome.storage.local.get([CACHE_KEY]);
        if (cacheResult[CACHE_KEY]) {
            const parsed = cacheResult[CACHE_KEY];
            translationCache = parsed.exact || {};
            normalizedCache = parsed.normalized || {};
        }
    } catch (e) {
        console.error('Error loading cache:', e);
    }
    
    // Start if enabled
    if (settings.isEnabled) {
        startWatching();
    }
    
    // Listen for messages
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.action === 'updateSettings') {
            const wasEnabled = settings.isEnabled;
            settings = message.settings;
            
            // Update subtitle style
            updateSubtitleStyle();
            
            // Start/stop based on new settings
            if (settings.isEnabled && !wasEnabled) {
                startWatching();
            } else if (!settings.isEnabled && wasEnabled) {
                stopWatching();
            }
            
            sendResponse({ success: true });
        }
        return true;
    });
}

// Create and style subtitle element
function createSubtitleElement() {
    let subtitle = document.getElementById('readaloud-translator-subtitle');
    if (!subtitle) {
        subtitle = document.createElement('div');
        subtitle.id = 'readaloud-translator-subtitle';
        document.body.appendChild(subtitle);
    }
    updateSubtitleStyle();
    return subtitle;
}

// Update subtitle styling
function updateSubtitleStyle() {
    const subtitle = document.getElementById('readaloud-translator-subtitle');
    if (subtitle) {
        subtitle.style.fontSize = settings.fontSize + 'px';
        
        // RTL for languages that need it
        const rtlLanguages = ['fa', 'ar', 'he', 'ur'];
        if (rtlLanguages.includes(settings.targetLanguage)) {
            subtitle.style.direction = 'rtl';
        } else {
            subtitle.style.direction = 'ltr';
        }
    }
}

// Start watching
function startWatching() {
    const subtitle = createSubtitleElement();
    subtitle.style.display = 'block';
    
    // Index all paragraphs for smart matching
    indexAllParagraphs();
    
    // Start background prefetching
    if (!backgroundPrefetchStarted) {
        backgroundPrefetchStarted = true;
        startBackgroundPrefetch();
    }
    
    observer = new MutationObserver((mutations) => {
        mutations.forEach((mutation) => {
            mutation.addedNodes.forEach((node) => {
                if (node.nodeType === 1) checkForReadAloud(node);
            });
            if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
                checkForReadAloud(mutation.target);
            }
        });
    });
    
    observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class']
    });
    
    // Start interval scanning (like the working HTML version)
    if (scanInterval) {
        clearInterval(scanInterval);
    }
    scanInterval = setInterval(scanForActiveReadout, 150);
}

// Index all paragraphs for location-aware matching
function indexAllParagraphs() {
    allParagraphs = [];
    const elements = document.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li');
    elements.forEach((el, index) => {
        const text = el.textContent.trim();
        if (text && text.length > 3) {
            allParagraphs.push({
                index: index,
                element: el,
                text: text,
                normalized: normalizeText(text)
            });
        }
    });
    console.log('Indexed', allParagraphs.length, 'paragraphs');
}

// Background prefetch first 20 paragraphs
async function startBackgroundPrefetch() {
    await new Promise(resolve => setTimeout(resolve, 1000)); // Wait 1 sec for page to settle
    
    for (let i = 0; i < Math.min(20, allParagraphs.length); i++) {
        const text = allParagraphs[i].text;
        const norm = allParagraphs[i].normalized;
        const cacheKey = `${settings.targetLanguage}:${text}`;
        const normCacheKey = `${settings.targetLanguage}:${norm}`;
        
        if (!translationCache[cacheKey] && !normalizedCache[normCacheKey]) {
            await translateAndCache(text);
            await new Promise(resolve => setTimeout(resolve, 300)); // Rate limiting
        }
    }
}

function stopWatching() {
    if (observer) {
        observer.disconnect();
        observer = null;
    }
    
    if (scanInterval) {
        clearInterval(scanInterval);
        scanInterval = null;
    }
    
    const subtitle = document.getElementById('readaloud-translator-subtitle');
    if (subtitle) {
        subtitle.style.display = 'none';
    }
    
    currentTranslation = '';
    currentOriginalText = '';
    currentSentence = '';
}

function checkForReadAloud(element) {
    if (element.tagName === 'MSREADOUTSPAN') {
        handleMsreadoutspan(element);
    }
    const spans = element.querySelectorAll('msreadoutspan');
    spans.forEach(handleMsreadoutspan);
}

function handleMsreadoutspan(span) {
    if (!settings.isEnabled) return;
    
    if (span.classList.contains('msreadout-line-highlight')) {
        // Get the FULL PARAGRAPH text (like the working HTML version)
        const parentParagraph = findParentParagraph(span);
        if (parentParagraph) {
            const fullText = parentParagraph.textContent.trim();
            
            // Only update if sentence changed (prevents flickering)
            if (fullText && fullText !== currentSentence) {
                currentSentence = fullText;
                showTranslation(fullText, span);
                predictAndPrefetch(span);
            }
        }
    }
}

function scanForActiveReadout() {
    if (!settings.isEnabled) return;
    
    const lineHighlight = document.querySelector('msreadoutspan.msreadout-line-highlight');
    if (lineHighlight) {
        // Get the FULL PARAGRAPH text (like the working HTML version)
        const parentParagraph = findParentParagraph(lineHighlight);
        if (parentParagraph) {
            const fullText = parentParagraph.textContent.trim();
            
            // Only update if sentence changed (prevents flickering)
            if (fullText && fullText !== currentSentence) {
                currentSentence = fullText;
                showTranslation(fullText, lineHighlight);
                predictAndPrefetch(lineHighlight);
            }
        }
    }
}

// Show translation with SMART LOCATION-AWARE matching
async function showTranslation(text, element) {
    const subtitle = document.getElementById('readaloud-translator-subtitle');
    if (!subtitle) return;
    
    const normalized = normalizeText(text);
    
    // RULE 1: Check if current translation covers this text
    if (currentTranslation && currentOriginalText) {
        const currentNorm = normalizeText(currentOriginalText);
        if (currentNorm.includes(normalized) || normalized.includes(currentNorm)) {
            return; // Keep current translation - it covers this
        }
    }
    
    // RULE 2: Find parent paragraph for location-aware search
    const parentParagraph = findParentParagraph(element);
    if (parentParagraph) {
        const translation = findTranslationByLocation(parentParagraph, text);
        if (translation) {
            subtitle.textContent = translation;
            currentTranslation = translation;
            currentOriginalText = text;
            return;
        }
    }
    
    // RULE 3: Try direct cache with language key
    const cacheKey = `${settings.targetLanguage}:${text}`;
    const normCacheKey = `${settings.targetLanguage}:${normalized}`;
    
    if (translationCache[cacheKey]) {
        subtitle.textContent = translationCache[cacheKey];
        currentTranslation = translationCache[cacheKey];
        currentOriginalText = text;
        return;
    }
    
    if (normalizedCache[normCacheKey]) {
        subtitle.textContent = normalizedCache[normCacheKey];
        currentTranslation = normalizedCache[normCacheKey];
        currentOriginalText = text;
        return;
    }
    
    // Cache miss - translate and prefetch nearby
    subtitle.textContent = 'Translating...';
    
    try {
        const translation = await translateWithGoogle(text, settings.targetLanguage);
        translationCache[cacheKey] = translation;
        normalizedCache[normCacheKey] = translation;
        subtitle.textContent = translation;
        currentTranslation = translation;
        currentOriginalText = text;
        
        saveCache();
        predictAndPrefetch(element);
    } catch (error) {
        console.error('Translation error:', error);
        subtitle.textContent = 'Translation error';
    }
}

// Find translation by DOM location (search nearby paragraphs only)
function findTranslationByLocation(paragraphElement, text) {
    const normalized = normalizeText(text);
    
    // Find this paragraph in our index
    let currentIndex = -1;
    for (let i = 0; i < allParagraphs.length; i++) {
        if (allParagraphs[i].element === paragraphElement) {
            currentIndex = i;
            break;
        }
    }
    
    if (currentIndex === -1) return null;
    
    // Search only ±2 paragraphs (5 total) - prevents wrong chapter matches!
    const searchRange = 2;
    const startIndex = Math.max(0, currentIndex - searchRange);
    const endIndex = Math.min(allParagraphs.length - 1, currentIndex + searchRange);
    
    // Try exact match in range
    for (let i = startIndex; i <= endIndex; i++) {
        const para = allParagraphs[i];
        if (para.normalized === normalized) {
            const cacheKey = `${settings.targetLanguage}:${para.text}`;
            if (translationCache[cacheKey]) {
                return translationCache[cacheKey];
            }
        }
    }
    
    // Try partial match in range
    for (let i = startIndex; i <= endIndex; i++) {
        const para = allParagraphs[i];
        if (para.normalized.includes(normalized) || normalized.includes(para.normalized)) {
            const cacheKey = `${settings.targetLanguage}:${para.text}`;
            if (translationCache[cacheKey]) {
                return translationCache[cacheKey];
            }
        }
    }
    
    return null;
}

// Predict and prefetch next paragraphs
function predictAndPrefetch(element) {
    const parentParagraph = findParentParagraph(element);
    if (!parentParagraph) return;
    
    // Find current index
    let currentIndex = -1;
    for (let i = 0; i < allParagraphs.length; i++) {
        if (allParagraphs[i].element === parentParagraph) {
            currentIndex = i;
            break;
        }
    }
    
    if (currentIndex === -1) return;
    
    // Prefetch next 10 paragraphs
    for (let i = 1; i <= 10; i++) {
        const nextIndex = currentIndex + i;
        if (nextIndex < allParagraphs.length) {
            const text = allParagraphs[nextIndex].text;
            const norm = allParagraphs[nextIndex].normalized;
            const cacheKey = `${settings.targetLanguage}:${text}`;
            const normCacheKey = `${settings.targetLanguage}:${norm}`;
            
            if (!translationCache[cacheKey] && !normalizedCache[normCacheKey]) {
                translateAndCache(text);
            }
        }
    }
}

// Prefetch nearby - REMOVED, using predictAndPrefetch instead

function findParentParagraph(element) {
    let current = element;
    for (let i = 0; i < 10 && current; i++) {
        if (current.tagName && ['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI'].includes(current.tagName)) {
            return current;
        }
        current = current.parentElement;
    }
    return null;
}

async function translateAndCache(text) {
    const cacheKey = `${settings.targetLanguage}:${text}`;
    const normCacheKey = `${settings.targetLanguage}:${normalizeText(text)}`;
    
    if (translationCache[cacheKey] || normalizedCache[normCacheKey]) return;
    
    try {
        const translation = await translateWithGoogle(text, settings.targetLanguage);
        translationCache[cacheKey] = translation;
        normalizedCache[normCacheKey] = translation;
        saveCache();
    } catch (error) {
        console.error('Prefetch error:', error);
    }
}

// Save cache
async function saveCache() {
    try {
        await chrome.storage.local.set({
            [CACHE_KEY]: {
                exact: translationCache,
                normalized: normalizedCache,
                timestamp: new Date().toISOString()
            }
        });
    } catch (e) {
        console.error('Error saving cache:', e);
    }
}

// Google Translate with chunking
async function translateWithGoogle(text, targetLang) {
    const maxLength = 2000;
    
    if (text.length <= maxLength) {
        return await translateChunk(text, targetLang);
    } else {
        const sentences = text.match(/[^.!?]+[.!?]+/g) || [text];
        let chunks = [];
        let currentChunk = '';
        
        for (const sentence of sentences) {
            if ((currentChunk + sentence).length <= maxLength) {
                currentChunk += sentence;
            } else {
                if (currentChunk) chunks.push(currentChunk);
                currentChunk = sentence;
            }
        }
        if (currentChunk) chunks.push(currentChunk);
        
        const translations = await Promise.all(chunks.map(chunk => translateChunk(chunk, targetLang)));
        return translations.join(' ');
    }
}

async function translateChunk(text, targetLang) {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${targetLang}&dt=t&q=${encodeURIComponent(text)}`;
    
    const response = await fetch(url);
    if (!response.ok) throw new Error('Translation API error');
    
    const data = await response.json();
    if (data && data[0]) {
        return data[0].map(item => item[0]).join('');
    }
    
    throw new Error('Invalid translation response');
}

// Initialize
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
