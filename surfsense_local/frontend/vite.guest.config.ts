import { readFileSync } from "node:fs"
import { fileURLToPath, URL } from "node:url"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig, type Plugin } from "vite"

// The owner's strings name owner routes and features; a guest gets only its own.
function guestMessagesOnly(): Plugin {
  return {
    name: "guest-messages-only",
    enforce: "pre",
    transform(code, id) {
      if (!/translations\/vi\.json$/.test(id)) return
      const kept = Object.entries(
        JSON.parse(code) as Record<string, string>
      ).filter(([key]) =>
        /^(guest_|file_viewers_|chat_citation_panel_|chat_inline_citation_|external_links_)/.test(
          key
        )
      )
      return JSON.stringify(Object.fromEntries(kept))
    },
  }
}

// public/ also holds the desktop's icons, which the guest door must not serve.
function guestFavicon(): Plugin {
  return {
    name: "guest-favicon",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "favicon.svg",
        source: readFileSync(new URL("./public/favicon.svg", import.meta.url)),
      })
    },
  }
}

export default defineConfig({
  publicDir: false,
  plugins: [guestMessagesOnly(), guestFavicon(), react(), tailwindcss()],
  resolve: {
    alias: [
      {
        find: "@/i18n/intl",
        replacement: fileURLToPath(
          new URL("./src/guest/intl.ts", import.meta.url)
        ),
      },
      {
        find: "@",
        replacement: fileURLToPath(new URL("./src", import.meta.url)),
      },
    ],
  },
  build: {
    outDir: "dist-guest",
    sourcemap: false,
    rolldownOptions: {
      input: fileURLToPath(new URL("./guest.html", import.meta.url)),
    },
  },
})
