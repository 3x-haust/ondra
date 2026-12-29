import { render } from "solid-js/web";
import "./lib/theme";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/chat.css";
import "./styles/canvas.css";
import "./styles/pulls.css";
import "./styles/changes.css";
import "./styles/memory.css";
import "./styles/results.css";
import "./styles/settings.css";
import "./styles/context.css";
import "./styles/tools.css";
import "./styles/viz.css";
import "./styles/onboarding.css";
import "./styles/devices.css";
import App from "./App";
import "./styles/hover.css";
import { keepStrayKeysOut } from "./lib/strayKeys";
import { installTooltips } from "./ui/tooltip";
import { Capture } from "./views/Capture";
import { VizGallery } from "./views/VizGallery";
import { Pet } from "./pet/Pet";
import "./pet/pet.css";

const isCapture = location.hash === "#capture";
const isPet = location.hash.startsWith("#pet");
document.documentElement.classList.toggle("capture-window", isCapture);
document.documentElement.classList.toggle("pet-window", isPet);
const isGallery = new URLSearchParams(location.search).has("gallery");
render(() => (isCapture ? <Capture /> : isPet ? <Pet /> : isGallery ? <VizGallery /> : <App />), document.getElementById("root") as HTMLElement);

keepStrayKeysOut();
installTooltips();

if (!CSS.supports("field-sizing", "content")) {
  const grow = (t: HTMLTextAreaElement) => {
    t.style.height = "auto";
    t.style.height = `${t.scrollHeight + 2}px`;
  };
  document.addEventListener("input", (e) => e.target instanceof HTMLTextAreaElement && e.target.matches(".textarea, .mem-text, .md-text") && grow(e.target), true);
  document.addEventListener("focusin", (e) => e.target instanceof HTMLTextAreaElement && e.target.matches(".textarea, .mem-text, .md-text") && grow(e.target), true);
}
