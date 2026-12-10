import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { inspectGodotProject, parseProjectGodot, parseTresHeader, parseTscn } from "../src/inspect"

const scratch = mkdtempSync(path.join(tmpdir(), "river-godot-inspect-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }))

const SAMPLE_PROJECT_GODOT = `; Engine configuration file.
config_version=5

[application]

config/name="Park Walk"
run/main_scene="res://scenes/main.tscn"

[autoload]

GameState="*res://scripts/game_state.gd"
RiverBridge="*res://addons/river/river_bridge.gd"
Helper="res://scripts/helper.gd"

[display]

window/size/viewport_width=1280
window/size/viewport_height=720

[editor_plugins]

enabled=PackedStringArray("res://addons/river/plugin.cfg", "res://addons/other/plugin.cfg")

[input]

move_left={
"deadzone": 0.5,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"keycode":4194319)]
}
jump={
"deadzone": 0.2,
"events": []
}
`

const SAMPLE_TSCN = `[gd_scene load_steps=4 format=3 uid="uid://scene123"]

[ext_resource type="Script" uid="uid://script1" path="res://scripts/main.gd" id="1_main"]
[ext_resource type="PackedScene" path="res://scenes/player.tscn" id="2_player"]
[ext_resource type="Script" path="res://scripts/hud.gd" id="3_hud"]

[node name="Main" type="Node2D"]
script = ExtResource("1_main")
gravity = 980.0
spawn_point = Vector2(120, 64)

[node name="Player" parent="." instance=ExtResource("2_player") groups=["actors", "player"]]
speed = 240

[node name="UI" type="CanvasLayer" parent="."]

[node name="StartButton" type="Button" parent="UI"]
script = ExtResource("3_hud")
text = "Play Now"

[connection signal="pressed" from="UI/StartButton" to="." method="_on_start_pressed" flags=3]
`

const SAMPLE_TRES = `[gd_resource type="SpriteFrames" script_class="HeroFrames" load_steps=2 format=3 uid="uid://frames1"]

[ext_resource type="Texture2D" uid="uid://tex1" path="res://art/hero.png" id="1_tex"]

[resource]
animations = []
`

describe("parseProjectGodot", () => {
  it("parses application metadata, autoloads, input actions, viewport size, and enabled plugins", () => {
    const cfg = parseProjectGodot(SAMPLE_PROJECT_GODOT)
    expect(cfg).toEqual({
      configVersion: 5,
      applicationName: "Park Walk",
      mainScene: "res://scenes/main.tscn",
      viewportWidth: 1280,
      viewportHeight: 720,
      autoloads: [
        { name: "GameState", path: "res://scripts/game_state.gd", singleton: true },
        { name: "RiverBridge", path: "res://addons/river/river_bridge.gd", singleton: true },
        { name: "Helper", path: "res://scripts/helper.gd", singleton: false },
      ],
      inputActions: ["move_left", "jump"],
      enabledPlugins: ["res://addons/river/plugin.cfg", "res://addons/other/plugin.cfg"],
    })
  })
})

describe("parseTscn", () => {
  it("parses node hierarchy, resolved scripts and instances, property overrides, groups, and connections", () => {
    const scene = parseTscn(SAMPLE_TSCN)
    expect(scene.format).toBe(3)
    expect(scene.uid).toBe("uid://scene123")
    expect(scene.loadSteps).toBe(4)
    expect(scene.extResources).toHaveLength(3)

    expect(scene.nodes).toEqual([
      {
        name: "Main",
        type: "Node2D",
        path: ".",
        script: "res://scripts/main.gd",
        properties: {
          gravity: "980.0",
          spawn_point: "Vector2(120, 64)",
        },
      },
      {
        name: "Player",
        instance: "res://scenes/player.tscn",
        parent: ".",
        path: "Player",
        groups: ["actors", "player"],
        properties: {
          speed: "240",
        },
      },
      {
        name: "UI",
        type: "CanvasLayer",
        parent: ".",
        path: "UI",
        properties: {},
      },
      {
        name: "StartButton",
        type: "Button",
        parent: "UI",
        path: "UI/StartButton",
        script: "res://scripts/hud.gd",
        properties: {
          text: '"Play Now"',
        },
      },
    ])

    expect(scene.connections).toEqual([
      {
        signal: "pressed",
        from: "UI/StartButton",
        to: ".",
        method: "_on_start_pressed",
        flags: 3,
      },
    ])
  })
})

describe("parseTresHeader", () => {
  it("parses resource type, script_class, uid, and ext_resources", () => {
    const header = parseTresHeader(SAMPLE_TRES)
    expect(header).toEqual({
      type: "SpriteFrames",
      scriptClass: "HeroFrames",
      uid: "uid://frames1",
      format: 3,
      loadSteps: 2,
      extResources: [
        {
          id: "1_tex",
          type: "Texture2D",
          uid: "uid://tex1",
          path: "res://art/hero.png",
        },
      ],
    })
  })
})

describe("inspectGodotProject", () => {
  it("walks a Godot project and returns a JSON-serializable inspection summary", async () => {
    const dir = path.join(scratch, "demo-project")
    mkdirSync(path.join(dir, "scenes"), { recursive: true })
    mkdirSync(path.join(dir, "scripts"), { recursive: true })
    mkdirSync(path.join(dir, "art"), { recursive: true })
    mkdirSync(path.join(dir, ".godot"), { recursive: true })

    writeFileSync(path.join(dir, "project.godot"), SAMPLE_PROJECT_GODOT, "utf8")
    writeFileSync(path.join(dir, "scenes", "main.tscn"), SAMPLE_TSCN, "utf8")
    writeFileSync(path.join(dir, "art", "hero.tres"), SAMPLE_TRES, "utf8")
    writeFileSync(
      path.join(dir, "scripts", "main.gd"),
      "@tool\nclass_name MainStage\nextends Node2D\n\nfunc _ready() -> void:\n\tpass\n",
      "utf8",
    )
    // Files under .godot must be ignored.
    writeFileSync(path.join(dir, ".godot", "ignored.gd"), "extends Node\n", "utf8")

    const info = await inspectGodotProject(dir)
    const roundTripped = JSON.parse(JSON.stringify(info))
    expect(roundTripped).toEqual(info)

    expect(info.applicationName).toBe("Park Walk")
    expect(info.mainScene).toBe("res://scenes/main.tscn")
    expect(info.viewportWidth).toBe(1280)
    expect(info.viewportHeight).toBe(720)
    expect(info.autoloads.map((a) => a.name)).toEqual(["GameState", "RiverBridge", "Helper"])
    expect(info.inputActions).toEqual(["move_left", "jump"])
    expect(info.enabledPlugins).toEqual(["res://addons/river/plugin.cfg", "res://addons/other/plugin.cfg"])

    expect(info.scenes.map((s) => s.path)).toEqual(["res://scenes/main.tscn"])
    expect(info.scenes[0]?.nodes).toHaveLength(4)
    expect(info.scripts).toEqual([
      {
        path: "res://scripts/main.gd",
        className: "MainStage",
        extends: "Node2D",
        isTool: true,
      },
    ])
    expect(info.resources).toEqual([
      {
        path: "res://art/hero.tres",
        type: "SpriteFrames",
        scriptClass: "HeroFrames",
        uid: "uid://frames1",
        format: 3,
        loadSteps: 2,
        extResources: [
          {
            id: "1_tex",
            type: "Texture2D",
            uid: "uid://tex1",
            path: "res://art/hero.png",
          },
        ],
      },
    ])
  })
})
