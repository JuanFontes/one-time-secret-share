"use strict";

// Apply a saved choice before the body renders. The media query works without JS.
{
    const sheet = document.getElementById("dark-theme");
    const system = sheet.media;
    const key = "secret-share-theme";
    function apply(value) {
        sheet.media = value === "dark" ? "all" : value === "light" ? "not all" : system;
    }

    let choice = "auto";
    try {
        const saved = localStorage.getItem(key);
        if (saved === "light" || saved === "dark") choice = saved;
    } catch { /* Storage is optional. */ }
    apply(choice);

    document.addEventListener("DOMContentLoaded", () => {
        const select = document.getElementById("theme");
        select.value = choice;
        select.parentElement.hidden = false;
        select.addEventListener("change", () => {
            apply(select.value);
            try {
                if (select.value === "auto") localStorage.removeItem(key);
                else localStorage.setItem(key, select.value);
            } catch { /* Keep the choice on this page when storage is disabled. */ }
        });
    });
}
