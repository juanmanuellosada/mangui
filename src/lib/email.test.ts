import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

const sendMail = vi.fn()
const createTransport = vi.fn(() => ({ sendMail }))
vi.mock("nodemailer", () => ({ default: { createTransport } }))

const SMTP_ENV = {
  SMTP_HOST: "email-smtp.sa-east-1.amazonaws.com",
  SMTP_PORT: "587",
  SMTP_USER: "user",
  SMTP_PASS: "pass",
  EMAIL_FROM: "mangui <hola@mangui.com.ar>",
}

async function loadEmail() {
  vi.resetModules()
  return import("./email")
}

describe("sendEmail", () => {
  beforeEach(() => {
    sendMail.mockReset()
    createTransport.mockClear()
    for (const key of [...Object.keys(SMTP_ENV), "SMTP_SECURE"]) vi.stubEnv(key, "")
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("sends through SMTP with the configured sender and returns the message id", async () => {
    for (const [key, value] of Object.entries(SMTP_ENV)) vi.stubEnv(key, value)
    sendMail.mockResolvedValue({ messageId: "<abc@mangui.com.ar>" })
    const { sendEmail } = await loadEmail()

    const result = await sendEmail({
      to: "user@example.com",
      subject: "Hola",
      html: "<p>hola</p>",
      replyTo: "soporte@mangui.com.ar",
    })

    expect(result).toEqual({ id: "<abc@mangui.com.ar>" })
    expect(createTransport).toHaveBeenCalledWith({
      host: "email-smtp.sa-east-1.amazonaws.com",
      port: 587,
      secure: false,
      auth: { user: "user", pass: "pass" },
    })
    expect(sendMail).toHaveBeenCalledWith({
      from: "mangui <hola@mangui.com.ar>",
      to: "user@example.com",
      subject: "Hola",
      html: "<p>hola</p>",
      replyTo: "soporte@mangui.com.ar",
    })
  })

  it("skips sending and reports it when SMTP_HOST is not set", async () => {
    const { sendEmail } = await loadEmail()

    const result = await sendEmail({ to: "user@example.com", subject: "Hola", html: "<p>hola</p>" })

    expect(result).toEqual({ error: "SMTP_HOST not configured" })
    expect(sendMail).not.toHaveBeenCalled()
  })

  it("returns the SMTP error instead of throwing", async () => {
    for (const [key, value] of Object.entries(SMTP_ENV)) vi.stubEnv(key, value)
    sendMail.mockRejectedValue(new Error("454 Throttling failure"))
    const { sendEmail } = await loadEmail()

    const result = await sendEmail({ to: "user@example.com", subject: "Hola", html: "<p>hola</p>" })

    expect(result).toEqual({ error: "454 Throttling failure" })
  })

  it("still requires react or html, as before", async () => {
    for (const [key, value] of Object.entries(SMTP_ENV)) vi.stubEnv(key, value)
    const { sendEmail } = await loadEmail()

    const result = await sendEmail({ to: "user@example.com", subject: "Hola" })

    expect(result).toEqual({ error: "Either `react` or `html` must be provided." })
    expect(sendMail).not.toHaveBeenCalled()
  })
})
