"use strict";

const language = document.documentElement.lang;
const t = (en, pt) => language === "pt-BR" ? pt : en;

function setHeading(title) {
    document.title = `${title} · One-Time Secret Share`;
    document.querySelector("h1").textContent = title;
}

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
        setHeading(t("Closed", "Página fechada"));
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
    const numbers = new Intl.NumberFormat(language);
    const maximum = numbers.format(max);

    function validate(submitting) {
        // A textarea's value uses LF, matching the server's newline normalization.
        const bytes = encoder.encode(editor.value).length;
        size.textContent = `${numbers.format(bytes)} / ${maximum} bytes`;
        let message = "";
        if (bytes > max) {
            message = t(`Shorten your secret to ${maximum} bytes or fewer.`,
                `Reduza o segredo para no máximo ${maximum} bytes.`);
        } else if (editor.value.includes("\0")) {
            message = t("Remove null characters from your secret.", "Remova os caracteres nulos do segredo.");
        } else if (submitting && !editor.value.trim()) {
            message = t("Enter a secret with at least one non-space character.",
                "Digite um segredo com pelo menos um caractere que não seja um espaço.");
        }
        if (error.textContent !== message) error.textContent = message;
        editor.setAttribute("aria-invalid", String(Boolean(message)));
        return !message;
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
        refreshError.textContent = "";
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
            refreshError.textContent = t("Couldn’t refresh the form. Your draft is still here. Try again.",
                "Não foi possível atualizar o formulário. Seu rascunho continua aqui. Tente novamente.");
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
        status.textContent = "";
        status.classList.remove("error");
        try {
            if (window.isSecureContext && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(field.value);
                status.textContent = t("Copied", "Copiado");
                return;
            }
        } catch {
            // Permission denied or clipboard unavailable. Keep manual copy usable.
        }
        field.focus();
        field.select();
        status.classList.add("error");
        status.textContent = t("Couldn’t copy. Use your device’s Copy command on the selected text.",
            "Não foi possível copiar. Use o comando Copiar do seu dispositivo no texto selecionado.");
    });
}

const qrToggle = document.querySelector('[aria-controls="qr-code"]');
if (qrToggle) {
    const qr = document.getElementById("qr-code");
    qrToggle.hidden = false;
    qrToggle.addEventListener("click", () => {
        qr.hidden = !qr.hidden;
        qrToggle.setAttribute("aria-expanded", String(!qr.hidden));
        qrToggle.querySelector("span").textContent = qr.hidden
            ? t("Show QR code", "Mostrar QR Code") : t("Hide QR code", "Ocultar QR Code");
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
        status.textContent = "";
        status.classList.remove("error");
        button.disabled = true;
        try {
            await navigator.share({ url: field.value });
        } catch (error) {
            if (error?.name === "AbortError" || !available()) return;
            status.classList.add("error");
            status.textContent = t("Couldn’t share. Use Copy link instead.",
                "Não foi possível compartilhar. Use Copiar link.");
        } finally {
            button.disabled = false;
        }
    });
}

const deadline = document.querySelector("time[data-remaining-ms]");
if (deadline) {
    deadline.textContent = new Date(deadline.dateTime).toLocaleString(language, {
        dateStyle: "medium", timeStyle: "long",
    });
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
        message.textContent = another
            ? t("The time limit has passed. Create a new link to share again.",
                "O prazo terminou. Crie outro link para compartilhar de novo.")
            : t("The time limit has passed. Ask the sender for a new link.",
                "O prazo terminou. Peça um novo link a quem enviou.");
        setHeading(t("Link expired", "Link expirado"));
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
        countdown.textContent = hours ? t(`${major} hr ${minor} min left`, `${major} h ${minor} min restantes`)
            : major ? t(`${major} min ${minor} sec left`, `${major} min ${minor} s restantes`)
            : t(`${minor} sec left`, minor === 1 ? "1 s restante" : `${minor} s restantes`);

        // Hidden tabs only need the final deadline. Refresh immediately on return.
        const next = remaining - (ticks - 1) * unit;
        timer = setTimeout(updateDeadline, Math.ceil(document.hidden ? remaining : next));
    }
    document.addEventListener("visibilitychange", updateDeadline);
    window.addEventListener("pagehide", () => clearTimeout(timer));
    updateDeadline();
    setupSharing(until);
}
