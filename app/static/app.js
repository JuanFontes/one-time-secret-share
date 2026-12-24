"use strict";

const editor = document.getElementById("secret");
const closedPage = document.getElementById("closed");
const form = document.querySelector("form");

// Keep reload and Back from resubmitting the sensitive form body.
if (closedPage) {
    history.replaceState(null, "", closedPage.dataset.closedUrl);
}

function clearFields() {
    // Remove both the live value and the original markup used by form resets.
    for (const field of document.querySelectorAll('textarea, input[type="hidden"]')) {
        field.value = "";
        field.defaultValue = "";
    }
}

function clearPage() {
    clearFields();
    if (closedPage) {
        document.title = "Closed · One-Time Secret Share";
        document.querySelector("h1").textContent = "Closed";
        document.getElementById("content").replaceChildren();
        closedPage.hidden = false;
    }
}

window.addEventListener("pagehide", clearPage);
window.addEventListener("pageshow", (event) => {
    const historyVisit = performance.getEntriesByType("navigation")[0]?.type === "back_forward";
    if (!event.persisted && !historyVisit) return;

    if (closedPage) {
        clearPage();
    } else if (event.persisted && form) {
        // Get a fresh form token without replaying an earlier POST.
        window.location.replace(form.action);
    } else if (editor) {
        editor.value = "";
    }
});

document.getElementById("close")?.addEventListener("click", (event) => {
    event.preventDefault();
    clearPage();
    window.location.replace(event.currentTarget.href);
});

if (editor) {
    const size = document.getElementById("size");
    const error = document.getElementById("secret-error");
    const max = Number(editor.dataset.maxBytes);
    const encoder = new TextEncoder();

    function validate(submitting) {
        // A textarea's value uses LF, matching the server's newline normalization.
        const bytes = encoder.encode(editor.value).length;
        size.textContent = `${bytes.toLocaleString()} / ${max.toLocaleString()} bytes`;
        let message = "";
        if (bytes > max) {
            message = `Shorten your secret to ${max.toLocaleString()} bytes or fewer.`;
        } else if (editor.value.includes("\0")) {
            message = "Remove null characters from your secret.";
        } else if (submitting && !editor.value.trim()) {
            message = "Enter a secret with at least one non-space character.";
        }
        if (error.textContent !== message) error.textContent = message;
        editor.setAttribute("aria-invalid", String(Boolean(message)));
        return !message;
    }

    editor.addEventListener("input", () => validate(false));
    document.getElementById("expire").addEventListener("change", (event) => {
        event.target.removeAttribute("aria-invalid");
        document.getElementById("expiry-error").textContent = "";
    });
    form.addEventListener("submit", (event) => {
        if (!validate(true)) {
            event.preventDefault();
            editor.focus();
        }
    });
}

form?.addEventListener("submit", (event) => {
    if (event.defaultPrevented) return;
    // Discourage double clicks without trapping users after a cancelled navigation.
    // The server enforces single use even if a slow request is submitted twice.
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    setTimeout(() => { button.disabled = false; }, 2000);
});

const copyButton = document.querySelector("[data-copy]");
if (copyButton) {
    const field = document.getElementById(copyButton.dataset.copy);
    const status = document.getElementById("copy-status");
    copyButton.hidden = false;
    copyButton.addEventListener("click", async () => {
        status.textContent = "";
        status.classList.remove("error");
        try {
            if (window.isSecureContext && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(field.value);
                status.textContent = "Copied";
                return;
            }
        } catch {
            // Permission denied or clipboard unavailable. Keep manual copy usable.
        }
        field.focus();
        field.select();
        status.classList.add("error");
        status.textContent = "Couldn’t copy. Use your device’s Copy command on the selected text.";
    });
}

const deadline = document.querySelector("time[data-remaining-ms]");
if (deadline) {
    deadline.textContent = new Date(deadline.dateTime).toLocaleString(undefined, {
        dateStyle: "medium", timeStyle: "long",
    });
    const countdown = document.getElementById("remaining");
    // A clock adjustment must never discard the only way to revoke a live link.
    const until = performance.now() + Number(deadline.dataset.remainingMs);
    let timer;

    function expireLink() {
        const content = document.getElementById("content");
        const another = content.querySelector(".action");
        const hadFocus = content.contains(document.activeElement);
        clearFields();
        const message = document.createElement("p");
        message.setAttribute("role", "status");
        message.textContent = "The time limit has passed. Create a new link to share again.";
        document.title = "Link expired · One-Time Secret Share";
        document.querySelector("h1").textContent = "Link expired";
        content.replaceChildren(message, another);
        if (hadFocus) another.focus();
    }

    function updateDeadline() {
        clearTimeout(timer);
        if (!deadline.isConnected) return;
        const remaining = until - performance.now();
        if (remaining <= 0) return expireLink();

        const hours = remaining >= 3600000;
        const unit = hours ? 60000 : 1000;
        const ticks = Math.ceil(remaining / unit);
        const major = Math.floor(ticks / 60);
        const minor = ticks % 60;
        countdown.textContent = hours ? `${major} hr ${minor} min left`
            : major ? `${major} min ${minor} sec left` : `${minor} sec left`;

        // Hidden tabs only need the final deadline. Refresh immediately on return.
        const next = remaining - (ticks - 1) * unit;
        timer = setTimeout(updateDeadline, Math.ceil(document.hidden ? remaining : next));
    }
    document.addEventListener("visibilitychange", updateDeadline);
    window.addEventListener("pagehide", () => clearTimeout(timer));
    updateDeadline();
}
