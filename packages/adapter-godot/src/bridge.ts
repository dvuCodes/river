import { createConnection, type Socket } from "node:net"
import type { ProbeNodeDigest } from "./probe"

export interface GodotBridgeClientOptions {
  /** Loopback host where `river_bridge.gd` listens. Defaults to `"127.0.0.1"`. */
  host?: string
  /** TCP port matching `RIVER_BRIDGE_PORT`. */
  port: number
  /** Default timeout in milliseconds for connect and RPC calls. Defaults to `10_000`. */
  timeoutMs?: number
}

export interface GodotBridgePingResult {
  ok: boolean
  engine: string
  version: string
  scene: string
}

export interface GodotBridgeSceneTreeParams {
  root?: string
  watch?: Record<string, readonly string[]>
}

export interface GodotBridgeSceneTreeResult {
  nodes: ProbeNodeDigest[]
}

export interface GodotBridgeSetPropResult<T = unknown> {
  ok: boolean
  value: T
}

export interface GodotBridgeActionResult {
  ok: boolean
}

export class GodotBridgeError extends Error {
  readonly code?: number

  constructor(message: string, code?: number) {
    super(message)
    this.name = "GodotBridgeError"
    if (code !== undefined) this.code = code
  }
}

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface RpcResponseEnvelope {
  id?: number | string | null
  result?: unknown
  error?: { code?: number; message?: string }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Newline-delimited JSON-RPC 2.0 TCP client for River's `river_bridge.gd` node.
 */
export class GodotBridgeClient {
  readonly host: string
  readonly port: number
  readonly timeoutMs: number

  private socket: Socket | null = null
  private buffer = ""
  private nextId = 0
  private readonly pending = new Map<number, PendingRpc>()

  constructor(options: GodotBridgeClientOptions) {
    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
      throw new Error(`river: invalid Godot bridge port ${String(options.port)} (expected 1..65535)`)
    }
    this.host = options.host ?? "127.0.0.1"
    this.port = options.port
    this.timeoutMs = options.timeoutMs ?? 10_000
  }

  get connected(): boolean {
    return this.socket !== null && !this.socket.destroyed && this.socket.writable
  }

  connect(timeoutMs = this.timeoutMs): Promise<void> {
    if (this.connected) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const sock = createConnection({ host: this.host, port: this.port })
      sock.setEncoding("utf8")
      sock.setNoDelay(true)

      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        sock.destroy()
        reject(new Error(`river: timed out connecting to Godot bridge at ${this.host}:${this.port} after ${timeoutMs}ms`))
      }, timeoutMs)

      sock.once("connect", () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.socket = sock
        this.buffer = ""
        sock.on("data", (chunk: string) => this.onData(chunk))
        sock.on("error", (err: Error) => this.failAll(err))
        sock.on("close", () => {
          if (this.socket === sock) this.socket = null
          this.failAll(new Error("river: Godot bridge connection closed"))
        })
        resolve()
      })

      sock.once("error", (err: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        sock.destroy()
        reject(err)
      })
    })
  }

  /**
   * Poll TCP connect until `river_bridge.gd` starts listening or `timeoutMs` elapses.
   */
  static async connectWhenReady(
    options: GodotBridgeClientOptions & { retryIntervalMs?: number; signal?: AbortSignal },
  ): Promise<GodotBridgeClient> {
    const deadline = Date.now() + (options.timeoutMs ?? 15_000)
    const retryIntervalMs = options.retryIntervalMs ?? 100
    let lastError: Error | undefined

    while (Date.now() < deadline) {
      if (options.signal?.aborted) {
        throw new Error("river: aborted while waiting for Godot bridge")
      }
      const remaining = Math.max(100, Math.min(1_000, deadline - Date.now()))
      const client = new GodotBridgeClient(options)
      try {
        await client.connect(remaining)
        return client
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
        await client.close()
        if (Date.now() >= deadline) break
        await delay(Math.min(retryIntervalMs, Math.max(1, deadline - Date.now())))
      }
    }

    throw new Error(
      `river: could not connect to Godot bridge at ${options.host ?? "127.0.0.1"}:${options.port}` +
        (lastError ? `: ${lastError.message}` : ""),
    )
  }

  close(): Promise<void> {
    const sock = this.socket
    this.socket = null
    this.buffer = ""
    this.failAll(new Error("river: Godot bridge client closed"))
    if (!sock || sock.destroyed) return Promise.resolve()
    return new Promise((resolve) => {
      sock.once("close", () => resolve())
      sock.end()
      sock.destroy()
    })
  }

  request<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs = this.timeoutMs): Promise<T> {
    const sock = this.socket
    if (!sock || sock.destroyed || !sock.writable) {
      return Promise.reject(new Error("river: Godot bridge client is not connected"))
    }

    const id = ++this.nextId
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    })

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`river: Godot bridge RPC "${method}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })

      sock.write(`${payload}\n`, "utf8", (err) => {
        if (!err) return
        const entry = this.pending.get(id)
        if (!entry) return
        this.pending.delete(id)
        clearTimeout(entry.timer)
        entry.reject(err)
      })
    })
  }

  ping(): Promise<GodotBridgePingResult> {
    return this.request<GodotBridgePingResult>("ping")
  }

  sceneTree(params: GodotBridgeSceneTreeParams = {}): Promise<GodotBridgeSceneTreeResult> {
    const payload: Record<string, unknown> = {}
    if (params.root !== undefined) payload.root = params.root
    if (params.watch !== undefined) payload.watch = params.watch
    return this.request<GodotBridgeSceneTreeResult>("scene_tree", payload)
  }

  async getProp<T = unknown>(node: string, prop: string): Promise<T> {
    const res = await this.request<{ value: T }>("get_prop", { node, prop })
    return res.value
  }

  setProp<T = unknown>(node: string, prop: string, value: unknown): Promise<GodotBridgeSetPropResult<T>> {
    return this.request<GodotBridgeSetPropResult<T>>("set_prop", { node, prop, value })
  }

  pressAction(action: string, strength?: number): Promise<GodotBridgeActionResult> {
    return this.request<GodotBridgeActionResult>(
      "press_action",
      strength !== undefined ? { action, strength } : { action },
    )
  }

  releaseAction(action: string): Promise<GodotBridgeActionResult> {
    return this.request<GodotBridgeActionResult>("release_action", { action })
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    while (true) {
      const nl = this.buffer.indexOf("\n")
      if (nl === -1) break
      const line = this.buffer.slice(0, nl).trim()
      this.buffer = this.buffer.slice(nl + 1)
      if (!line) continue
      this.handleLine(line)
    }
  }

  private handleLine(line: string): void {
    let parsed: RpcResponseEnvelope
    try {
      parsed = JSON.parse(line) as RpcResponseEnvelope
    } catch {
      return
    }
    const id = typeof parsed.id === "number" ? parsed.id : Number(parsed.id)
    if (!Number.isInteger(id)) return
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    clearTimeout(entry.timer)
    if (parsed.error) {
      entry.reject(new GodotBridgeError(parsed.error.message ?? "Godot bridge RPC error", parsed.error.code))
    } else {
      entry.resolve(parsed.result)
    }
  }

  private failAll(err: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      this.pending.delete(id)
      entry.reject(err)
    }
  }
}
