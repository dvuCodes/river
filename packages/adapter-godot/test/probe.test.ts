import { spawn } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { GodotBridgeClient, GodotBridgeError } from "../src/bridge"
import { checkGodotProject } from "../src/check"
import { installGodotRuntime } from "../src/index"
import { GODOT_PROBE_SCRIPT, probeGodotScene } from "../src/probe"

function allocateEphemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as AddressInfo | null
      const port = addr?.port
      srv.close((closeErr) => {
        if (closeErr) reject(closeErr)
        else if (!port) reject(new Error("failed to allocate ephemeral port"))
        else resolve(port)
      })
    })
  })
}

const bin = process.env.GODOT_BIN
const scratch = mkdtempSync(path.join(tmpdir(), "river-godot-probe-test-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }))

const STRICT_PROJECT_GODOT = [
  "config_version=5",
  "",
  "[application]",
  'config/name="probe-test"',
  "",
  "[debug]",
  "file_logging/enable_file_logging=false",
  "file_logging/enable_file_logging.pc=false",
  "gdscript/warnings/untyped_declaration=2",
  "gdscript/warnings/inferred_declaration=2",
  "gdscript/warnings/unused_variable=2",
  "gdscript/warnings/unused_parameter=2",
  "gdscript/warnings/shadowed_variable=2",
  "",
  "[input]",
  'jump={"deadzone": 0.5, "events": []}',
  "",
].join("\n")

const STAGE_SCRIPT = `extends Node2D

var score: int = 10
var frames_seen: int = 0
var jump_frames: int = 0


func _physics_process(_delta: float) -> void:
	frames_seen += 1
	if Input.is_action_pressed("jump"):
		jump_frames += 1


func add_score(delta_points: int) -> int:
	score += delta_points
	var lbl: Label = get_node("HUD") as Label
	if lbl != null:
		lbl.text = "Score: %d" % score
	return score
`

const STAGE_TSCN = `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://stage.gd" id="1_stage"]

[node name="Stage" type="Node2D"]
script = ExtResource("1_stage")

[node name="Hero" type="Node2D" parent="."]
position = Vector2(10, 20)

[node name="HUD" type="Label" parent="."]
position = Vector2(4, 8)
text = "Score: 10"
`

describe.skipIf(!bin)("probeGodotScene & river_bridge (GODOT_BIN)", { timeout: 60_000 }, () => {
  it("boots a real .tscn, runs set_prop, call, action_press, wait_frames, and snapshot", async () => {
    const dir = path.join(scratch, "scene-probe")
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, "project.godot"), STRICT_PROJECT_GODOT, "utf8")
    writeFileSync(path.join(dir, "stage.gd"), STAGE_SCRIPT, "utf8")
    writeFileSync(path.join(dir, "stage.tscn"), STAGE_TSCN, "utf8")

    const res = await probeGodotScene(
      dir,
      {
        scene: "res://stage.tscn",
        watch: {
          ".": ["score", "frames_seen", "jump_frames"],
        },
        steps: [
          { op: "snapshot", label: "initial" },
          { op: "set_prop", node: ".", prop: "score", value: 25 },
          { op: "set_prop", node: "Hero", prop: "position", value: [42, 84] },
          { op: "call", node: ".", method: "add_score", args: [15] },
          { op: "action_press", action: "jump" },
          { op: "wait_frames", count: 3 },
          { op: "action_release", action: "jump" },
          { op: "wait_frames", count: 1 },
          { op: "snapshot", label: "after" },
        ],
      },
      { bin: bin! },
    )

    expect(res.errors).toEqual([])
    expect(res.ok).toBe(true)
    expect(res.snapshots).toHaveLength(2)

    const initial = res.snapshots[0]!
    expect(initial.label).toBe("initial")
    const initRoot = initial.nodes.find((n) => n.path === ".")
    const initHero = initial.nodes.find((n) => n.path === "Hero")
    const initHud = initial.nodes.find((n) => n.path === "HUD")

    expect(initRoot?.class).toBe("Node2D")
    expect(initRoot?.script).toBe("res://stage.gd")
    expect(initRoot?.props?.score).toBe(10)
    expect(initHero?.position).toEqual([10, 20])
    expect(initHero?.visible).toBe(true)
    expect(initHud?.class).toBe("Label")
    expect(initHud?.text).toBe("Score: 10")

    // Verify call return value
    const callStep = res.steps.find((s) => s.op === "call")
    expect(callStep?.ok).toBe(true)
    expect(callStep?.returnValue).toBe(40)

    // Verify after snapshot reflects set_prop, call, and wait_frames + input action
    const after = res.snapshots[1]!
    const afterRoot = after.nodes.find((n) => n.path === ".")
    const afterHero = after.nodes.find((n) => n.path === "Hero")
    const afterHud = after.nodes.find((n) => n.path === "HUD")

    expect(afterRoot?.props?.score).toBe(40)
    expect(Number(afterRoot?.props?.frames_seen)).toBeGreaterThanOrEqual(4)
    expect(Number(afterRoot?.props?.jump_frames)).toBeGreaterThanOrEqual(1)
    expect(afterHero?.position).toEqual([42, 84])
    expect(afterHero?.globalPosition).toEqual([42, 84])
    expect(afterHud?.text).toBe("Score: 40")
  })

  it("strict --check-only passes on river_bridge.gd, river_plugin.gd, and probe.gd", async () => {
    const dir = path.join(scratch, "strict-bridge-check")
    mkdirSync(dir, { recursive: true })
    await installGodotRuntime(dir)
    writeFileSync(path.join(dir, "project.godot"), STRICT_PROJECT_GODOT, "utf8")

    mkdirSync(path.join(dir, "tools"), { recursive: true })
    copyFileSync(GODOT_PROBE_SCRIPT, path.join(dir, "tools", "probe.gd"))

    const bridgeCheck = await checkGodotProject(dir, {
      bin: bin!,
      scripts: [
        "res://addons/river/river_bridge.gd",
        "res://addons/river/river_plugin.gd",
        "res://tools/probe.gd",
      ],
    })
    expect(bridgeCheck.diagnostics).toEqual([])
    expect(bridgeCheck.ok).toBe(true)
  })

  it("river_bridge.gd stays inactive without RIVER_BRIDGE_PORT and dispatches JSON-RPC methods cleanly", async () => {
    const dir = path.join(scratch, "bridge-rpc-test")
    mkdirSync(dir, { recursive: true })
    await installGodotRuntime(dir)
    writeFileSync(path.join(dir, "project.godot"), STRICT_PROJECT_GODOT, "utf8")
    writeFileSync(path.join(dir, "stage.gd"), STAGE_SCRIPT, "utf8")
    writeFileSync(path.join(dir, "stage.tscn"), STAGE_TSCN, "utf8")

    const bridgeScene = `[gd_scene load_steps=3 format=3]

[ext_resource type="Script" path="res://stage.gd" id="1_stage"]
[ext_resource type="Script" path="res://addons/river/river_bridge.gd" id="2_bridge"]

[node name="Stage" type="Node2D"]
script = ExtResource("1_stage")

[node name="Hero" type="Node2D" parent="."]
position = Vector2(5, 15)

[node name="HUD" type="Label" parent="."]
text = "Hello"

[node name="RiverBridge" type="Node" parent="."]
script = ExtResource("2_bridge")
`
    writeFileSync(path.join(dir, "bridge_stage.tscn"), bridgeScene, "utf8")

    const res = await probeGodotScene(
      dir,
      {
        scene: "res://bridge_stage.tscn",
        watch: { RiverBridge: ["_server"] },
        steps: [
          { op: "snapshot", label: "init" },
          { op: "call", node: "RiverBridge", method: "_handle_line", args: ['{"id":1,"method":"ping"}'] },
          { op: "call", node: "RiverBridge", method: "_handle_line", args: ['{"id":2,"method":"set_prop","params":{"node":"Stage/HUD","prop":"text","value":"Updated"}}'] },
          { op: "call", node: "RiverBridge", method: "_handle_line", args: ['{"id":3,"method":"get_prop","params":{"node":"Stage/HUD","prop":"text"}}'] },
          { op: "call", node: "RiverBridge", method: "_handle_line", args: ['{"id":4,"method":"scene_tree","params":{"root":"Stage"}}'] },
          { op: "call", node: "RiverBridge", method: "_handle_line", args: ['{"id":5,"method":"press_action","params":{"action":"jump"}}'] },
          { op: "call", node: "RiverBridge", method: "_handle_line", args: ['{"id":6,"method":"release_action","params":{"action":"jump"}}'] },
        ],
      },
      { bin: bin! },
    )

    expect(res.errors).toEqual([])
    expect(res.ok).toBe(true)

    const bridgeNode = res.snapshots[0]?.nodes.find((n) => n.path === "RiverBridge")
    expect(bridgeNode?.props?._server).toBeNull()

    const pingRet = res.steps[1]?.returnValue as { result?: { ok?: boolean; engine?: string } }
    expect(pingRet?.result?.ok).toBe(true)
    expect(pingRet?.result?.engine).toBe("godot")

    const getRet = res.steps[3]?.returnValue as { result?: { value?: string } }
    expect(getRet?.result?.value).toBe("Updated")

    const treeRet = res.steps[4]?.returnValue as { result?: { nodes?: { path: string }[] } }
    expect(treeRet?.result?.nodes?.some((n) => n.path === "HUD")).toBe(true)

    const pressRet = res.steps[5]?.returnValue as { result?: { ok?: boolean } }
    const releaseRet = res.steps[6]?.returnValue as { result?: { ok?: boolean } }
    expect(pressRet?.result?.ok).toBe(true)
    expect(releaseRet?.result?.ok).toBe(true)
  })

  it("connects GodotBridgeClient over live 127.0.0.1 TCP to headless Godot with RIVER_BRIDGE_PORT", async () => {
    const dir = path.join(scratch, "bridge-live-tcp")
    mkdirSync(dir, { recursive: true })
    await installGodotRuntime(dir)
    writeFileSync(path.join(dir, "project.godot"), STRICT_PROJECT_GODOT, "utf8")
    writeFileSync(path.join(dir, "stage.gd"), STAGE_SCRIPT, "utf8")

    const bridgeScene = `[gd_scene load_steps=3 format=3]

[ext_resource type="Script" path="res://stage.gd" id="1_stage"]
[ext_resource type="Script" path="res://addons/river/river_bridge.gd" id="2_bridge"]

[node name="Stage" type="Node2D"]
script = ExtResource("1_stage")

[node name="Hero" type="Node2D" parent="."]
position = Vector2(5, 15)

[node name="HUD" type="Label" parent="."]
text = "Hello"

[node name="RiverBridge" type="Node" parent="."]
script = ExtResource("2_bridge")
`
    writeFileSync(path.join(dir, "bridge_stage.tscn"), bridgeScene, "utf8")

    const port = await allocateEphemeralPort()
    const child = spawn(bin!, ["--headless", "--path", dir, "res://bridge_stage.tscn"], {
      env: { ...process.env, RIVER_BRIDGE_PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })

    let output = ""
    const collect = (chunk: Buffer) => {
      output += chunk.toString("utf8")
    }
    child.stdout.on("data", collect)
    child.stderr.on("data", collect)

    const abort = new AbortController()
    const exitPromise = new Promise<number | null>((resolve) => {
      child.once("close", (code) => {
        abort.abort()
        resolve(code)
      })
    })

    let client: GodotBridgeClient | null = null
    try {
      client = await GodotBridgeClient.connectWhenReady({
        host: "127.0.0.1",
        port,
        timeoutMs: 20_000,
        retryIntervalMs: 100,
        signal: abort.signal,
      })

      const ping = await client.ping()
      expect(ping.ok).toBe(true)
      expect(ping.engine).toBe("godot")
      expect(ping.version).toMatch(/^4\./)
      expect(ping.scene).toBe("res://bridge_stage.tscn")

      const tree = await client.sceneTree({ watch: { ".": ["score"] } })
      const rootNode = tree.nodes.find((n) => n.path === ".")
      const heroNode = tree.nodes.find((n) => n.path === "Hero")
      const hudNode = tree.nodes.find((n) => n.path === "HUD")
      expect(rootNode?.class).toBe("Node2D")
      expect(rootNode?.props?.score).toBe(10)
      expect(heroNode?.position).toEqual([5, 15])
      expect(hudNode?.text).toBe("Hello")

      expect(await client.getProp<string>("HUD", "text")).toBe("Hello")
      const setHud = await client.setProp<string>("HUD", "text", "Updated over TCP")
      expect(setHud).toEqual({ ok: true, value: "Updated over TCP" })
      expect(await client.getProp<string>("HUD", "text")).toBe("Updated over TCP")

      const setHero = await client.setProp<[number, number]>("Hero", "position", [99, 123])
      expect(setHero).toEqual({ ok: true, value: [99, 123] })
      expect(await client.getProp<[number, number]>("Hero", "position")).toEqual([99, 123])

      await expect(client.getProp("DoesNotExist", "text")).rejects.toBeInstanceOf(GodotBridgeError)
    } catch (err) {
      throw new Error(`${err instanceof Error ? err.message : String(err)}\nGodot output:\n${output}`)
    } finally {
      await client?.close()
      if (child.exitCode === null && !child.killed) {
        child.kill()
      }
      await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 5_000))])
    }
  })
})
