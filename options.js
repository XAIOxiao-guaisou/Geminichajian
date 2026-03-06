// Save settings
document.getElementById('save').onclick = () => {
    const cutRight = parseInt(document.getElementById('cutRight').value);
    const cutBottom = parseInt(document.getElementById('cutBottom').value);

    chrome.storage.sync.set({ cutRight, cutBottom }, () => {
        const btn = document.getElementById('save');
        const originalText = btn.textContent;
        btn.textContent = "设置已生效";
        setTimeout(() => btn.textContent = originalText, 2000);
    });
};

// Load settings
chrome.storage.sync.get({
    cutRight: 83,
    cutBottom: 83
}, (data) => {
    document.getElementById('cutRight').value = data.cutRight;
    document.getElementById('cutBottom').value = data.cutBottom;
});
