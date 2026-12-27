import { createRoot } from "react-dom/client"
import "../index.css"
import "./guest.css"
import { App } from "./app"

// Opening another link in the same tab only changes the fragment.
window.addEventListener("hashchange", () => location.reload())

createRoot(document.getElementById("root")!).render(<App />)
