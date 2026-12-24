// The embedded script starts with the same static messages used by the server.
const browserLanguage = document.documentElement.lang;
const languageSelect = document.getElementById("language");
const languageKey = "secret-share-language";
const main = document.querySelector("main");
const onLanguageChange = [];
let language = browserLanguage;

function t(key) {
    return messages[key][language];
}

function setHeading(key) {
    main.dataset.title = key;
    document.title = `${t(key)} · One-Time Secret Share`;
    document.querySelector("h1").textContent = t(key);
}

// Keep the message key with the current state (copy result, QR toggle, etc.).
function setMessage(element, key) {
    if (key) element.dataset.i18n = key;
    else delete element.dataset.i18n;
    element.textContent = key ? t(key) : "";
}

function applyLanguage() {
    language = languageSelect.value === "auto" ? browserLanguage : languageSelect.value;
    document.documentElement.lang = language;
    setHeading(main.dataset.title);
    // Only update explicitly marked UI text. Form values and private fields stay intact.
    for (const node of document.querySelectorAll("[data-i18n]")) {
        node.textContent = t(node.dataset.i18n);
    }
    for (const node of document.querySelectorAll("[data-label]")) {
        node.setAttribute("aria-label", t(node.dataset.label));
    }
    for (const render of onLanguageChange) render();
}

try {
    const saved = localStorage.getItem(languageKey);
    if (["en", "pt-BR", "es"].includes(saved)) languageSelect.value = saved;
} catch { /* Storage is optional. */ }
languageSelect.addEventListener("change", () => {
    applyLanguage();
    try {
        if (languageSelect.value === "auto") localStorage.removeItem(languageKey);
        else localStorage.setItem(languageKey, languageSelect.value);
    } catch { /* Keep the choice on this page when storage is disabled. */ }
});

const editor = document.getElementById("secret");
const closedPage = document.getElementById("closed");
const form = document.querySelector("form");

// Keep reload and Back from resubmitting the sensitive form body.
if (closedPage) {
    history.replaceState(null, "", closedPage.dataset.closedUrl);
}

function clearFields() {
    document.querySelector("#qr-code path")?.removeAttribute("d");
    // Remove both the live value and the original markup used by form resets.
    for (const field of document.querySelectorAll('textarea, input[type="hidden"]')) {
        field.value = "";
        field.defaultValue = "";
    }
}

function clearPage() {
    clearFields();
    if (closedPage) {
        setHeading("closed");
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
    let bytes;
    let validation;
    let numbers;

    function renderSize() {
        const maximum = numbers.format(max);
        if (bytes === undefined) {
            size.textContent = t("maxBytes").replace("{max}", maximum);
            return; // Keep any validation error returned by the server.
        }
        size.textContent = `${numbers.format(bytes)} / ${maximum} bytes`;
        const message = validation ? t(validation).replace("{max}", maximum) : "";
        if (error.textContent !== message) error.textContent = message;
    }

    onLanguageChange.push(() => {
        editor.placeholder = t("placeholder");
        for (const option of document.getElementById("expire").options) {
            option.textContent = t("duration" + option.value);
        }
        numbers = new Intl.NumberFormat(language);
        renderSize();
    });

    function validate(submitting) {
        // A textarea's value uses LF, matching the server's newline normalization.
        bytes = encoder.encode(editor.value).length;
        validation = "";
        if (bytes > max) validation = "shortenSecret";
        else if (editor.value.includes("\0")) validation = "removeNull";
        else if (submitting && !editor.value.trim()) validation = "enterSecret";
        renderSize();
        editor.setAttribute("aria-invalid", String(Boolean(validation)));
        return !validation;
    }

    editor.addEventListener("input", () => validate(false));
    editor.addEventListener("invalid", event => {
        event.preventDefault();
        validate(true);
        editor.focus();
    });
    document.getElementById("expire").addEventListener("change", (event) => {
        event.target.removeAttribute("aria-invalid");
        document.getElementById("expiry-error").textContent = "";
    });
    const refreshAfter = Number(form.dataset.refreshAfter) * 1000;
    const submit = form.querySelector('button[type="submit"]');
    const expiry = document.getElementById("expire");
    const refreshError = document.getElementById("refresh-error");
    let started = performance.now();
    let opened = Date.now();
    let submission;
    form.addEventListener("submit", async (event) => {
        if (event.defaultPrevented || submit.disabled) {
            event.preventDefault();
            return;
        }
        if (!validate(true)) {
            event.preventDefault();
            editor.focus();
            return;
        }
        // The server deduplicates by token. Never replace it after a real POST.
        if (submission && !submission.defaultPrevented) return;
        if (Math.max(performance.now() - started, Date.now() - opened) < refreshAfter) {
            submission = event;
            return;
        }

        // Renew only on submit. Keep the draft in this tab until the GET succeeds.
        event.preventDefault();
        editor.readOnly = expiry.disabled = submit.disabled = true;
        setMessage(refreshError);
        try {
            const response = await fetch(form.action, {
                mode: "same-origin", redirect: "error", cache: "no-store",
                signal: AbortSignal.timeout(8000),
            });
            if (!response.ok) throw new Error();
            const page = new DOMParser().parseFromString(await response.text(), "text/html");
            const fresh = page.querySelector('form[action="/"][method="post"][data-refresh-after]');
            const token = fresh?.querySelector('input[type="hidden"][name="form_token"]')?.value;
            if (!token || !fresh.querySelector('textarea[name="secret"]')) throw new Error();
            if (!editor.value) return; // The page was cleared during navigation.
            form.elements.form_token.value = token;
            started = performance.now();
            opened = Date.now();
        } catch {
            setMessage(refreshError, "refreshFailed");
            return;
        } finally {
            editor.readOnly = expiry.disabled = submit.disabled = false;
        }
        form.requestSubmit();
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
        setMessage(status);
        status.classList.remove("error");
        try {
            if (window.isSecureContext && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(field.value);
                setMessage(status, "copied");
                return;
            }
        } catch {
            // Permission denied or clipboard unavailable. Keep manual copy usable.
        }
        field.focus();
        field.select();
        status.classList.add("error");
        setMessage(status, "copyFailed");
    });
}

const qrToggle = document.querySelector('[aria-controls="qr-code"]');
if (qrToggle) {
    const qr = document.getElementById("qr-code");
    qrToggle.hidden = false;
    qrToggle.addEventListener("click", () => {
        qr.hidden = !qr.hidden;
        qrToggle.setAttribute("aria-expanded", String(!qr.hidden));
        setMessage(qrToggle.querySelector("span"), qr.hidden ? "showQR" : "hideQR");
    });
}

function setupSharing(until) {
    const button = document.getElementById("share-link");
    if (!button || !window.isSecureContext || typeof navigator.share !== "function") return;
    const field = document.getElementById("secret-url");
    const status = document.getElementById("copy-status");
    const available = () => button.isConnected && field.value !== "" && performance.now() < until;
    try {
        if (navigator.canShare && !navigator.canShare({ url: field.value })) return;
    } catch {
        return;
    }
    button.hidden = false;
    button.addEventListener("click", async (event) => {
        if (!event.isTrusted || !available()) return;
        setMessage(status);
        status.classList.remove("error");
        button.disabled = true;
        try {
            await navigator.share({ url: field.value });
        } catch (error) {
            if (error?.name === "AbortError" || !available()) return;
            status.classList.add("error");
            setMessage(status, "shareFailed");
        } finally {
            button.disabled = false;
        }
    });
}

const deadline = document.querySelector("time[data-remaining-ms]");
if (deadline) {
    const countdown = document.getElementById("remaining");
    countdown.hidden = false;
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
        setMessage(message, another ? "expiredCreate" : "expiredAsk");
        setHeading("linkExpired");
        content.replaceChildren(message);
        if (another) content.append(another);
        if (hadFocus) {
            if (!another) message.tabIndex = -1;
            (another || message).focus();
        }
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
        const key = hours ? "hoursLeft" : major ? "minutesLeft" : minor === 1 ? "secondLeft" : "secondsLeft";
        countdown.textContent = t(key).replace("{major}", major).replace("{minor}", minor);

        // Hidden tabs only need the final deadline. Refresh immediately on return.
        const next = remaining - (ticks - 1) * unit;
        timer = setTimeout(updateDeadline, Math.ceil(document.hidden ? remaining : next));
    }
    document.addEventListener("visibilitychange", updateDeadline);
    window.addEventListener("pagehide", () => clearTimeout(timer));
    onLanguageChange.push(() => {
        if (!deadline.isConnected) return;
        deadline.textContent = new Date(deadline.dateTime).toLocaleString(language, {
            dateStyle: "medium", timeStyle: "long",
        });
        updateDeadline();
    });
    setupSharing(until);
}

applyLanguage();
languageSelect.parentElement.hidden = false;
