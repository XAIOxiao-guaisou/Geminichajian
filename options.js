// Save settings
document.getElementById('save').addEventListener('click', () => {
    const cutRight = parseInt(document.getElementById('cutRight').value, 10);
    const cutBottom = parseInt(document.getElementById('cutBottom').value, 10);

    chrome.storage.sync.set({ cutRight, cutBottom }, () => {
        const btn = document.getElementById('save');
        const originalText = btn.textContent;
        btn.textContent = "Saved! / 已保存!";

        const toast = document.getElementById('toast');
        toast.classList.add('show');

        setTimeout(() => {
            btn.textContent = originalText;
            toast.classList.remove('show');
        }, 2000);
    });
});

// Load settings
document.addEventListener('DOMContentLoaded', () => {
    chrome.storage.sync.get({
        cutRight: 83,
        cutBottom: 83
    }, (data) => {
        document.getElementById('cutRight').value = data.cutRight;
        document.getElementById('cutBottom').value = data.cutBottom;
    });
});