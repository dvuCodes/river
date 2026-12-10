extends SceneTree
## Captures consecutive River frames advancing real SceneTree physics and process frames between captures.
## Run: "$GODOT_BIN" --path <project> --disable-vsync -s <path>/capture_frames.gd -- --scene=<res://...> --setup=<res://...> --out=<abs>/frame --count=<n> --ticks=<t> [--wait=10]

const DEFAULT_WAIT_FRAMES: int = 10
const DEFAULT_TICKS: int = 3

var _scene_path: String = ""
var _setup_path: String = ""
var _out_prefix: String = ""
var _count: int = 1
var _ticks: int = DEFAULT_TICKS
var _wait_frames: int = DEFAULT_WAIT_FRAMES


func _initialize() -> void:
	for arg: String in OS.get_cmdline_user_args():
		if arg.begins_with("--scene="):
			_scene_path = arg.substr("--scene=".length())
		elif arg.begins_with("--setup="):
			_setup_path = arg.substr("--setup=".length())
		elif arg.begins_with("--out="):
			_out_prefix = arg.substr("--out=".length())
		elif arg.begins_with("--count="):
			_count = int(arg.substr("--count=".length()).to_float())
		elif arg.begins_with("--ticks="):
			_ticks = maxi(0, int(arg.substr("--ticks=".length()).to_float()))
		elif arg.begins_with("--wait="):
			_wait_frames = maxi(0, int(arg.substr("--wait=".length()).to_float()))
	if _scene_path.is_empty() or _out_prefix.is_empty() or _count < 1:
		push_error("capture_frames: --scene=<res://...>, --out=<prefix>, and --count>=1 are required")
		quit(1)
		return
	_run.call_deferred()


func _run() -> void:
	var out_dir: String = _out_prefix.get_base_dir()
	if not out_dir.is_empty() and not DirAccess.dir_exists_absolute(out_dir) and DirAccess.make_dir_recursive_absolute(out_dir) != OK:
		push_error("capture_frames: cannot create %s" % out_dir)
		quit(1)
		return

	var packed: PackedScene = load(_scene_path) as PackedScene
	if packed == null:
		push_error("capture_frames: cannot load scene %s" % _scene_path)
		quit(1)
		return

	var setup_script: GDScript = null
	if not _setup_path.is_empty():
		setup_script = load(_setup_path) as GDScript
		if setup_script == null or not setup_script.has_method("setup"):
			push_error("capture_frames: cannot load setup script %s (it needs a static func setup(scene))" % _setup_path)
			quit(1)
			return

	var scene: Node = packed.instantiate()
	root.add_child(scene)
	if setup_script != null:
		setup_script.call("setup", scene)

	await _wait_real_frames(_wait_frames)

	var ok: bool = true
	for shot: int in _count:
		await RenderingServer.frame_post_draw
		var frame_path: String = "%s_%02d.png" % [_out_prefix, shot]
		if not _save(frame_path):
			ok = false
			break
		if shot + 1 < _count:
			if _ticks > 0:
				await _wait_real_frames(_ticks)
			else:
				await process_frame

	scene.queue_free()
	await process_frame
	if ok:
		print("capture_frames: saved %d frame%s to %s_*.png" % [_count, "" if _count == 1 else "s", _out_prefix])
		quit(0)
	else:
		quit(1)


func _wait_real_frames(frames: int) -> void:
	for _i: int in frames:
		await physics_frame
		await process_frame


func _save(path: String) -> bool:
	var image: Image = root.get_texture().get_image()
	var err: Error = image.save_png(path) if image != null else ERR_CANT_CREATE
	if err != OK:
		push_error("capture_frames: cannot save %s (%s)" % [path, error_string(err)])
		return false
	return true
