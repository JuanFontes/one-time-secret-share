"use strict";

// This walkthrough uses a fixed fictional example and never submits a message.
const reveal = document.querySelector("#reveal");
const states = [
    ["••••", "1 reveal left", "Opening a link leaves the message hidden.", "Reveal example", "eye"],
    ["3582", "Link used", "The sample code is 3582. A second reveal will fail.", "Try the link again", "link"],
    ["––––", "Unavailable", "This link has already been used.", "Replay example", "rotate-ccw"],
];
let step = 0;
reveal.hidden = false;
reveal.addEventListener("click", () => {
    step = (step + 1) % states.length;
    const [code, status, hint, action, icon] = states[step];
    document.querySelectorAll(".digits span").forEach((digit, i) => digit.textContent = code[i]);
    document.querySelector("#state").textContent = status;
    document.querySelector("#hint").textContent = hint;
    reveal.querySelector("span").textContent = action;
    reveal.querySelector("use").setAttribute("href", "images/icons.svg#" + icon);
});

const screenImage = document.querySelector("#screen");
const steps = document.querySelectorAll(".steps a");
steps.forEach((link, i) => link.addEventListener("click", event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    steps.forEach(other => other.removeAttribute("aria-current"));
    link.setAttribute("aria-current", "step");
    document.querySelector(".step-summary").textContent = link.querySelector("p").textContent;
    screenImage.src = link.href;
    screenImage.alt = link.dataset.alt;
    document.querySelector(".preview").href = link.href;
    document.querySelector("figcaption a").href = link.href;
    document.querySelector("figcaption span").textContent =
        `0${i + 1} / 04 · ${link.querySelector("h3").textContent}`;
}));

document.querySelectorAll(".shell").forEach(shell => {
    const copy = shell.querySelector("button");
    const commands = shell.querySelector("pre code");
    copy.hidden = false;
    let reset;
    copy.addEventListener("click", async () => {
        const label = copy.querySelector("span");
        clearTimeout(reset);
        try {
            await navigator.clipboard.writeText(commands.textContent);
            label.textContent = "Copied";
        } catch {
            const range = document.createRange();
            range.selectNodeContents(commands);
            window.getSelection().removeAllRanges();
            window.getSelection().addRange(range);
            label.textContent = "Copy manually";
        }
        reset = setTimeout(() => label.textContent = "Copy", 3500);
    });
});
