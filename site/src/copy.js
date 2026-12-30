export function addCopyButtons() {
  for (const sample of document.querySelectorAll(".sample")) {
    const button = document.createElement("button");
    button.textContent = "Copy";
    button.onclick = async () => {
      await navigator.clipboard.writeText(sample.querySelector("code").textContent);
      button.textContent = "Copied";
      setTimeout(() => (button.textContent = "Copy"), 1500);
    };
    sample.append(button);
  }
}
