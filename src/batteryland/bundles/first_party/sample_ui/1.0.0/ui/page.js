// Stage 1 sample: the host imports this URL as a trusted first-party module.
// The contract is the default export; mount returns an idempotent cleanup.
export default function mount(root) {
  const section = document.createElement("section");
  section.className = "bl-sample-ui";

  const heading = document.createElement("h2");
  heading.textContent = "捆绑包界面样例";

  const note = document.createElement("p");
  note.textContent = "这个页面来自一个热插拔的第一方界面模块，刷新后生效。";

  section.append(heading, note);
  root.replaceChildren(section);

  return () => {
    section.remove();
  };
}
