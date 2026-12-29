export const samples = {
  live: (lang) => `import { createRecognizer, wordsToText } from "tinyasr-web";

const mic = await createRecognizer({ lang: "${lang}" });

mic.on("partial", (words) => {
  draft.textContent = wordsToText(words);
});
mic.on("final", (words) => {
  page.append(wordsToText(words) + " ");
});
mic.on("turnEnd", () => {
  console.log("the speaker has finished");
});

startButton.onclick = () => mic.start();
stopButton.onclick = () => mic.stop();`,

  file: (lang) => `import { transcribe } from "tinyasr-web";

const result = await transcribe(fileInput.files[0], {
  lang: "${lang}",
  onProgress: ({ phase, progress }) => {
    console.log(phase, Math.round(progress * 100) + "%");
  },
});

result.text;
result.words;
result.srt;
result.vtt;`,

  headers: () => `Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp`,
};
