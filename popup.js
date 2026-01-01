// Default settings
const DEFAULT_SETTINGS = {
    isEnabled: false,
    targetLanguage: 'fa',  // Persian by default
    fontSize: 24
};

let currentSettings = { ...DEFAULT_SETTINGS };

// Load settings
async function loadSettings() {
    const result = await chrome.storage.local.get(['settings']);
    if (result.settings) {
        currentSettings = { ...DEFAULT_SETTINGS, ...result.settings };
    }
    updateUI();
}

// Save settings
async function saveSettings() {
    await chrome.storage.local.set({ settings: currentSettings });
    
    // Notify content script of settings change
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
        chrome.tabs.sendMessage(tab.id, {
            action: 'updateSettings',
            settings: currentSettings
        }).catch(() => {
            // Tab might not be ready, that's ok
        });
    }
}

// Toggle translator
async function toggle() {
    currentSettings.isEnabled = !currentSettings.isEnabled;
    await saveSettings();
    updateUI();
}

// Update UI
function updateUI() {
    const btn = document.getElementById('toggleBtn');
    const btnText = document.getElementById('btnText');
    const statusBadge = document.getElementById('statusBadge');
    
    if (currentSettings.isEnabled) {
        btn.classList.add('active');
        btnText.textContent = '✓ Translator Active';
        statusBadge.textContent = 'ON';
        statusBadge.className = 'status-badge on';
    } else {
        btn.classList.remove('active');
        btnText.textContent = 'Start Translator';
        statusBadge.textContent = 'OFF';
        statusBadge.className = 'status-badge off';
    }
    
    // Update language select
    document.getElementById('languageSelect').value = currentSettings.targetLanguage;
    
    // Update font size
    document.getElementById('fontSizeRange').value = currentSettings.fontSize;
    document.getElementById('fontSizeValue').textContent = currentSettings.fontSize + 'px';
}

// Language change
function onLanguageChange() {
    currentSettings.targetLanguage = document.getElementById('languageSelect').value;
    saveSettings();
}

// Font size change
function onFontSizeChange() {
    const value = document.getElementById('fontSizeRange').value;
    currentSettings.fontSize = parseInt(value);
    document.getElementById('fontSizeValue').textContent = value + 'px';
    saveSettings();
}

// Event listeners
document.getElementById('toggleBtn').addEventListener('click', toggle);
document.getElementById('languageSelect').addEventListener('change', onLanguageChange);
document.getElementById('fontSizeRange').addEventListener('input', onFontSizeChange);

// Initialize
loadSettings();
