// Local visual fixture. Tokens select independent guest API states.
import http from "node:http"
import { readFile } from "node:fs/promises"
import { extname, join, resolve } from "node:path"

const root = resolve("dist-guest")
const longTitle =
  "Tai_lieu_chia_se_ve_quy_trinh_va_chinh_sach_cua_noi_bo_phien_ban_chinh_thuc_cap_nhat_thang_mot_2026.pdf"
const citation = {
  source_id: 1,
  chunk_id: 7,
  document_id: 1,
  start_line: 1,
  end_line: 2,
  title: longTitle,
}
const source = {
  id: 1,
  title: longTitle,
  mime_type: "application/pdf",
}
const turn = {
  id: 1,
  question: "Tài liệu này nói về điều gì?",
  answer:
    "## Những điểm chính\n\nTài liệu giới thiệu **chính sách và quy trình** dành cho nhân viên. [citation:7]\n\n### Nội dung\n\n- Mục tiêu của chương trình\n- Điều kiện tham gia và cách thực hiện\n- Thời hạn và trách nhiệm của các bên\n\n| Hạng mục | Nội dung |\n| --- | --- |\n| Thời hạn | Theo quy định hiện hành |\n| Đối tượng | Nhân viên đủ điều kiện |\n\nBạn có thể mở đoạn trích để đọc thêm thông tin chi tiết.",
  citations: [citation],
  ending: null,
  created_at: "2026-12-27T00:00:00Z",
  conversation: "fixture_1",
}
const send = (res, status, data) => {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(data))
}
function pdf() {
  const parts = ["%PDF-1.4\n"]
  const offsets = [0]
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length 42 >>\nstream\nBT /F1 20 Tf 72 700 Td (Notebook) Tj ET\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(parts.join("")))
    parts.push(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`)
  }
  const xref = Buffer.byteLength(parts.join(""))
  parts.push(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`)
  for (const n of offsets.slice(1))
    parts.push(`${String(n).padStart(10, "0")} 00000 n \n`)
  parts.push(
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  )
  return parts.join("")
}
http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost")
    if (url.pathname.startsWith("/api/guest/")) {
      const state = req.headers["x-share-token"]
      if (!state || state === "dead")
        return send(res, 404, { code: "link_unavailable" })
      const route = url.pathname.slice("/api/guest".length)
      if (route === "/share")
        return send(res, 200, {
          name: "Tài liệu chia sẻ",
          kind: state === "read" ? "read" : "ask",
          modes: state === "read" ? [] : ["basic"],
          password_required: state === "password",
          unlocked: false,
          allow_download: state !== "no-download",
        })
      if (route === "/unlock") return send(res, 401, { code: "wrong_password" })
      if (route === "/sources")
        return send(res, 200, [
          ...(state === "read"
            ? [{ id: 3, title: "Hướng dẫn.md", mime_type: "text/markdown" }]
            : []),
          source,
          {
            id: 2,
            title: "Bang_tong_hop_" + "chi_tieu_".repeat(9) + "2026.docx",
            mime_type: null,
          },
        ])
      if (route === "/turns" && req.method === "GET")
        return send(
          res,
          200,
          state === "citation"
            ? [turn]
            : state === "conversations"
              ? [
                  turn,
                  {
                    ...turn,
                    id: 2,
                    question: "Các điều kiện tham gia là gì?",
                    conversation: "fixture_2",
                  },
                ]
              : []
        )
      if (route === "/turns" && req.method === "POST") {
        if (state === "quota")
          return send(res, 429, { code: "quota_exhausted" })
        if (state === "model")
          return send(res, 503, { code: "model_unavailable" })
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
        })
        res.write(
          `data: ${JSON.stringify({ type: "accepted", turn_id: 2, created_at: turn.created_at, conversation: "fixture_2" })}\n\n`
        )
        if (state === "answering") return
        for (const frame of [
          { type: "delta", text: turn.answer },
          { type: "citations", items: [citation] },
          { type: "completed", text: turn.answer },
        ])
          res.write(`data: ${JSON.stringify(frame)}\n\n`)
        return res.end("data: [DONE]\n\n")
      }
      if (/^\/turns\/[12]\/citations\/7$/.test(route))
        return send(res, 200, {
          id: 1,
          title: source.title,
          document_type: "FILE",
          workspace_id: 1,
          chunks: [
            {
              id: 7,
              content:
                "## Điều kiện áp dụng\n\nĐây là đoạn trích từ **tài liệu chia sẻ**, xem thêm [trang chính thức](https://example.com/chinh-sach).\n\n" +
                "Người tham gia cần đáp ứng đầy đủ điều kiện và nộp hồ sơ đúng hạn theo quy định hiện hành của đơn vị. ".repeat(
                  12
                ),
              position: 0,
              start_line: 1,
              end_line: 2,
            },
          ],
          total_chunks: 1,
          chunk_start_index: 0,
        })
      if (state === "read" && route === "/documents/3/view") {
        res.writeHead(200, { "content-type": "text/markdown" })
        return res.end(
          '# Hướng dẫn\n\nTài liệu đọc thử với [liên kết](https://example.com).\n\n## Bảng dữ liệu\n\n| Nội dung rất dài | Một cột dài nữa | Thêm cột | Cột cuối cùng |\n| --- | --- | --- | --- |\n| Đầu tiên | Thông tin | Giá trị | Kết thúc |\n\n## Mã nguồn\n\n```js\nconsole.log("hello")\n```\n\n## Sơ đồ\n\n```mermaid\nflowchart LR\n A[Bắt đầu] --> B[Hoàn tất]\n```\n'
        )
      }
      if (state === "read" && route === "/documents/1/view") {
        res.writeHead(200, { "content-type": "application/pdf" })
        return res.end(pdf())
      }
      if (route === "/documents/1/original" && state !== "no-download") {
        res.writeHead(200, { "content-type": "application/pdf" })
        return res.end(pdf())
      }
      return send(res, 404, { code: "not_found" })
    }
    const path =
      url.pathname === "/" || url.pathname === "/s"
        ? "/guest.html"
        : url.pathname
    const file = resolve(join(root, "." + path))
    if (!file.startsWith(root + "/") && !file.startsWith(root + "\\")) {
      res.writeHead(404)
      return res.end()
    }
    try {
      const content = await readFile(file)
      const type =
        {
          ".html": "text/html",
          ".js": "application/javascript",
          ".mjs": "application/javascript",
          ".css": "text/css",
          ".svg": "image/svg+xml",
          ".woff2": "font/woff2",
        }[extname(file)] || "application/octet-stream"
      res.writeHead(200, {
        "content-type": type,
        // The guest door's own policy (docker/surfsense/caddy/guest.caddy).
        "content-security-policy":
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      })
      res.end(content)
    } catch {
      res.writeHead(404)
      res.end()
    }
  })
  .listen(4179, "127.0.0.1", () =>
    console.log("Guest mock on http://127.0.0.1:4179")
  )
