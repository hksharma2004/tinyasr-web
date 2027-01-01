const ICON =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5" /></svg>';

export function addCopyButtons() {
  for (const sample of document.querySelectorAll(".sample")) {
    const button = document.createElement("button");
    button.innerHTML = `${ICON}<span>Copy</span>`;
    const label = button.querySelector("span");
    button.onclick = async () => {
      await navigator.clipboard.writeText(sample.querySelector("code").textContent);
      label.textContent = "Copied";
      button.classList.add("copied");
      setTimeout(() => {
        label.textContent = "Copy";
        button.classList.remove("copied");
      }, 1500);
    };
    sample.append(button);
  }
}
