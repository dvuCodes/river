extends SceneTree
## Boots a scene, executes a JSON plan of probe steps, captures compact SceneTree snapshots (and optional screenshots),
## and writes a structured JSON report to --result=<path>.
## Run: "$GODOT_BIN" --path <project> [--headless] -s <path>/probe.gd -- --plan=<abs>/plan.json --result=<abs>/result.json

var _plan_path: String = ""
var _result_path: String = ""
var _plan: Dictionary = {}


func _initialize() -> void:
	for arg: String in OS.get_cmdline_user_args():
		if arg.begins_with("--plan="):
			_plan_path = arg.substr("--plan=".length())
		elif arg.begins_with("--result="):
			_result_path = arg.substr("--result=".length())
	if _plan_path.is_empty() or _result_path.is_empty():
		push_error("probe: --plan=<path> and --result=<path> are required")
		quit(1)
		return
	var text: String = FileAccess.get_file_as_string(_plan_path)
	if text.is_empty():
		push_error("probe: cannot read plan %s (error %d)" % [_plan_path, FileAccess.get_open_error()])
		quit(1)
		return
	var parsed: Variant = JSON.parse_string(text)
	if not (parsed is Dictionary):
		push_error("probe: plan %s must be a JSON object" % _plan_path)
		quit(1)
		return
	_plan = parsed as Dictionary
	_run.call_deferred()


func _run() -> void:
	var scene_path: String = str(_plan.get("scene", ""))
	var out_dir: String = str(_plan.get("outDir", ""))
	var base_watch: Dictionary = _as_dict(_plan.get("watch", {}))
	var steps_raw: Variant = _plan.get("steps", [])
	var steps: Array = steps_raw as Array if steps_raw is Array else []

	var errors: Array[String] = []
	var snapshots: Array[Dictionary] = []
	var step_results: Array[Dictionary] = []

	if scene_path.is_empty():
		errors.append("probe: plan is missing scene path")
		_write_result(scene_path, snapshots, step_results, errors)
		quit(1)
		return

	var packed: PackedScene = load(scene_path) as PackedScene
	if packed == null:
		errors.append("probe: cannot load scene %s" % scene_path)
		_write_result(scene_path, snapshots, step_results, errors)
		quit(1)
		return

	var scene: Node = packed.instantiate()
	root.add_child(scene)

	var snap_index: int = 0
	for step_idx: int in range(steps.size()):
		var raw_step: Variant = steps[step_idx]
		if not (raw_step is Dictionary):
			var bad_msg: String = "step %d: expected object" % step_idx
			errors.append(bad_msg)
			step_results.append({ "index": step_idx, "op": "unknown", "ok": false, "error": bad_msg })
			continue

		var step: Dictionary = raw_step as Dictionary
		var op: String = str(step.get("op", ""))

		if op == "wait_frames":
			var count: int = maxi(0, int(str(step.get("count", 1)).to_float()))
			await _wait_real_frames(count)
			step_results.append({ "index": step_idx, "op": op, "ok": true })
		elif op == "action_press":
			var action_name: String = str(step.get("action", ""))
			var strength: float = float(step.get("strength", 1.0))
			if action_name.is_empty():
				var msg: String = "step %d: action_press requires action" % step_idx
				errors.append(msg)
				step_results.append({ "index": step_idx, "op": op, "ok": false, "error": msg })
			else:
				var ev: InputEventAction = InputEventAction.new()
				ev.action = StringName(action_name)
				ev.pressed = true
				ev.strength = strength
				Input.parse_input_event(ev)
				Input.action_press(StringName(action_name), strength)
				step_results.append({ "index": step_idx, "op": op, "ok": true })
		elif op == "action_release":
			var action_name: String = str(step.get("action", ""))
			if action_name.is_empty():
				var msg: String = "step %d: action_release requires action" % step_idx
				errors.append(msg)
				step_results.append({ "index": step_idx, "op": op, "ok": false, "error": msg })
			else:
				var ev: InputEventAction = InputEventAction.new()
				ev.action = StringName(action_name)
				ev.pressed = false
				ev.strength = 0.0
				Input.parse_input_event(ev)
				Input.action_release(StringName(action_name))
				step_results.append({ "index": step_idx, "op": op, "ok": true })
		elif op == "set_prop":
			var node_path: String = str(step.get("node", "."))
			var prop_name: String = str(step.get("prop", ""))
			var target: Node = _resolve_node(scene, node_path)
			if target == null:
				var msg: String = "step %d: node not found: %s" % [step_idx, node_path]
				errors.append(msg)
				step_results.append({ "index": step_idx, "op": op, "ok": false, "error": msg })
			elif prop_name.is_empty():
				var msg: String = "step %d: set_prop requires prop" % step_idx
				errors.append(msg)
				step_results.append({ "index": step_idx, "op": op, "ok": false, "error": msg })
			else:
				var existing: Variant = target.get(prop_name)
				var coerced: Variant = _coerce_value(step.get("value"), existing)
				target.set(prop_name, coerced)
				step_results.append({ "index": step_idx, "op": op, "ok": true, "value": _serialize_value(target.get(prop_name)) })
		elif op == "call":
			var node_path: String = str(step.get("node", "."))
			var method_name: String = str(step.get("method", ""))
			var target: Node = _resolve_node(scene, node_path)
			if target == null:
				var msg: String = "step %d: node not found: %s" % [step_idx, node_path]
				errors.append(msg)
				step_results.append({ "index": step_idx, "op": op, "ok": false, "error": msg })
			elif method_name.is_empty() or not target.has_method(method_name):
				var msg: String = "step %d: method not found on %s: %s" % [step_idx, node_path, method_name]
				errors.append(msg)
				step_results.append({ "index": step_idx, "op": op, "ok": false, "error": msg })
			else:
				var raw_args: Variant = step.get("args", [])
				var call_args: Array = []
				if raw_args is Array:
					for arg_item: Variant in (raw_args as Array):
						call_args.append(_coerce_value(arg_item, null))
				var ret: Variant = target.callv(method_name, call_args)
				step_results.append({ "index": step_idx, "op": op, "ok": true, "returnValue": _serialize_value(ret) })
		elif op == "snapshot":
			var label: String = str(step.get("label", "snapshot_%02d" % snap_index))
			var want_shot: bool = bool(step.get("screenshot", false))
			var step_watch: Dictionary = _as_dict(step.get("watch", {}))
			var merged_watch: Dictionary = _merge_watch(base_watch, step_watch)
			var nodes: Array[Dictionary] = []
			_collect_nodes(scene, scene, merged_watch, nodes)

			var snap: Dictionary = {
				"label": label,
				"nodes": nodes,
			}

			if want_shot:
				if out_dir.is_empty():
					var msg: String = "step %d: screenshot requested but outDir is empty" % step_idx
					errors.append(msg)
					step_results.append({ "index": step_idx, "op": op, "ok": false, "error": msg })
					snapshots.append(snap)
					snap_index += 1
					continue
				if not DirAccess.dir_exists_absolute(out_dir) and DirAccess.make_dir_recursive_absolute(out_dir) != OK:
					var msg: String = "step %d: cannot create outDir %s" % [step_idx, out_dir]
					errors.append(msg)
					step_results.append({ "index": step_idx, "op": op, "ok": false, "error": msg })
					snapshots.append(snap)
					snap_index += 1
					continue
				await RenderingServer.frame_post_draw
				var safe_name: String = _sanitize_filename(label)
				if safe_name.is_empty():
					safe_name = "snapshot_%02d" % snap_index
				var shot_path: String = "%s/%s.png" % [out_dir, safe_name]
				var tex: ViewportTexture = root.get_texture()
				var image: Image = tex.get_image() if tex != null else null
				var save_err: Error = image.save_png(shot_path) if image != null else ERR_CANT_CREATE
				if save_err != OK:
					var msg: String = "step %d: cannot save screenshot %s (%s)" % [step_idx, shot_path, error_string(save_err)]
					errors.append(msg)
					step_results.append({ "index": step_idx, "op": op, "ok": false, "error": msg })
				else:
					snap["screenshot"] = shot_path
					step_results.append({ "index": step_idx, "op": op, "ok": true, "screenshot": shot_path })
			else:
				step_results.append({ "index": step_idx, "op": op, "ok": true })

			snapshots.append(snap)
			snap_index += 1
		else:
			var msg: String = "step %d: unknown op %s (expected one of: wait_frames, action_press, action_release, set_prop, call, snapshot)" % [step_idx, op if not op.is_empty() else "<missing>"]
			errors.append(msg)
			step_results.append({ "index": step_idx, "op": op, "ok": false, "error": msg })

	var written: bool = _write_result(scene_path, snapshots, step_results, errors)
	scene.queue_free()
	await process_frame
	quit(0 if (written and errors.is_empty()) else 1)


func _wait_real_frames(frames: int) -> void:
	for _i: int in range(frames):
		await physics_frame
		await process_frame


func _resolve_node(scene: Node, node_path: String) -> Node:
	if node_path.is_empty() or node_path == ".":
		return scene
	var found: Node = scene.get_node_or_null(NodePath(node_path))
	if found != null:
		return found
	return root.get_node_or_null(NodePath(node_path))


func _collect_nodes(scene: Node, node: Node, watch: Dictionary, out: Array[Dictionary]) -> void:
	var rel_path: String = "." if node == scene else String(scene.get_path_to(node))
	var entry: Dictionary = {
		"path": rel_path,
		"name": String(node.name),
		"class": node.get_class(),
	}

	var scr: Variant = node.get_script()
	if scr is Script:
		var scr_path: String = (scr as Script).resource_path
		if not scr_path.is_empty():
			entry["script"] = scr_path

	if node is CanvasItem:
		entry["visible"] = (node as CanvasItem).visible
	elif node is Node3D:
		entry["visible"] = (node as Node3D).visible

	if node is Node2D:
		var n2d: Node2D = node as Node2D
		entry["position"] = [n2d.position.x, n2d.position.y]
		entry["globalPosition"] = [n2d.global_position.x, n2d.global_position.y]
	elif node is Control:
		var ctrl: Control = node as Control
		entry["position"] = [ctrl.position.x, ctrl.position.y]
		entry["globalPosition"] = [ctrl.global_position.x, ctrl.global_position.y]

	if node is Label:
		entry["text"] = (node as Label).text
	elif node is Button:
		entry["text"] = (node as Button).text
	elif node is RichTextLabel:
		entry["text"] = (node as RichTextLabel).text
	elif node is LineEdit:
		entry["text"] = (node as LineEdit).text
	elif node is TextEdit:
		entry["text"] = (node as TextEdit).text

	var watched_props: Array[String] = _watched_for_path(watch, rel_path)
	if not watched_props.is_empty():
		var props: Dictionary = {}
		for prop_name: String in watched_props:
			props[prop_name] = _serialize_value(node.get(prop_name))
		entry["props"] = props

	out.append(entry)

	for child: Node in node.get_children():
		_collect_nodes(scene, child, watch, out)


func _watched_for_path(watch: Dictionary, rel_path: String) -> Array[String]:
	var props: Array[String] = []
	var seen: Dictionary = {}
	for key: String in [rel_path, "*"]:
		if watch.has(key) and watch[key] is Array:
			for item: Variant in (watch[key] as Array):
				var prop_str: String = str(item)
				if not seen.has(prop_str):
					seen[prop_str] = true
					props.append(prop_str)
	return props


func _merge_watch(a: Dictionary, b: Dictionary) -> Dictionary:
	var merged: Dictionary = {}
	for k: Variant in a.keys():
		var ks: String = str(k)
		var arr: Array = []
		if a[k] is Array:
			arr.append_array(a[k] as Array)
		merged[ks] = arr
	for k: Variant in b.keys():
		var ks: String = str(k)
		var arr: Array = merged[ks] as Array if merged.has(ks) else []
		if b[k] is Array:
			for item: Variant in (b[k] as Array):
				if not arr.has(item):
					arr.append(item)
		merged[ks] = arr
	return merged


func _as_dict(val: Variant) -> Dictionary:
	return val as Dictionary if val is Dictionary else {}


func _sanitize_filename(raw: String) -> String:
	var out: String = ""
	for i: int in range(raw.length()):
		var ch: String = raw.substr(i, 1)
		if (ch >= "a" and ch <= "z") or (ch >= "A" and ch <= "Z") or (ch >= "0" and ch <= "9") or ch == "-" or ch == "_":
			out += ch
		else:
			out += "_"
	return out.strip_edges()


func _coerce_value(val: Variant, existing: Variant) -> Variant:
	if val is Dictionary:
		var d: Dictionary = val as Dictionary
		var t: String = str(d.get("$type", ""))
		if t == "Vector2":
			return Vector2(float(d.get("x", 0.0)), float(d.get("y", 0.0)))
		if t == "Vector2i":
			return Vector2i(int(d.get("x", 0)), int(d.get("y", 0)))
		if t == "Vector3":
			return Vector3(float(d.get("x", 0.0)), float(d.get("y", 0.0)), float(d.get("z", 0.0)))
		if t == "Color":
			return Color(float(d.get("r", 0.0)), float(d.get("g", 0.0)), float(d.get("b", 0.0)), float(d.get("a", 1.0)))
		if existing is Vector2 and d.has("x") and d.has("y"):
			return Vector2(float(d["x"]), float(d["y"]))
		if existing is Vector2i and d.has("x") and d.has("y"):
			return Vector2i(int(d["x"]), int(d["y"]))
		if existing is Vector3 and d.has("x") and d.has("y") and d.has("z"):
			return Vector3(float(d["x"]), float(d["y"]), float(d["z"]))
	if val is Array:
		var arr: Array = val as Array
		if existing is Vector2 and arr.size() == 2:
			return Vector2(float(arr[0]), float(arr[1]))
		if existing is Vector2i and arr.size() == 2:
			return Vector2i(int(arr[0]), int(arr[1]))
		if existing is Vector3 and arr.size() == 3:
			return Vector3(float(arr[0]), float(arr[1]), float(arr[2]))
		if existing is Color and (arr.size() == 3 or arr.size() == 4):
			return Color(float(arr[0]), float(arr[1]), float(arr[2]), float(arr[3]) if arr.size() == 4 else 1.0)
	if existing is int and val is float:
		return int(val)
	return val


func _serialize_value(val: Variant) -> Variant:
	if val == null or val is bool or val is int or val is float or val is String:
		return val
	if val is StringName or val is NodePath:
		return str(val)
	if val is Vector2:
		var v2: Vector2 = val as Vector2
		return [v2.x, v2.y]
	if val is Vector2i:
		var v2i: Vector2i = val as Vector2i
		return [v2i.x, v2i.y]
	if val is Vector3:
		var v3: Vector3 = val as Vector3
		return [v3.x, v3.y, v3.z]
	if val is Vector3i:
		var v3i: Vector3i = val as Vector3i
		return [v3i.x, v3i.y, v3i.z]
	if val is Rect2:
		var r2: Rect2 = val as Rect2
		return { "x": r2.position.x, "y": r2.position.y, "w": r2.size.x, "h": r2.size.y }
	if val is Color:
		var c: Color = val as Color
		return [c.r, c.g, c.b, c.a]
	if val is Array:
		var out_arr: Array = []
		for item: Variant in (val as Array):
			out_arr.append(_serialize_value(item))
		return out_arr
	if val is Dictionary:
		var out_dict: Dictionary = {}
		var src_dict: Dictionary = val as Dictionary
		for k: Variant in src_dict.keys():
			out_dict[str(k)] = _serialize_value(src_dict[k])
		return out_dict
	if val is Object:
		return (val as Object).get_class()
	return str(val)


func _write_result(scene_path: String, snapshots: Array[Dictionary], step_results: Array[Dictionary], errors: Array[String]) -> bool:
	var result_dir: String = _result_path.get_base_dir()
	if not result_dir.is_empty() and not DirAccess.dir_exists_absolute(result_dir):
		DirAccess.make_dir_recursive_absolute(result_dir)
	var file: FileAccess = FileAccess.open(_result_path, FileAccess.WRITE)
	if file == null:
		push_error("probe: cannot write result %s (error %d)" % [_result_path, FileAccess.get_open_error()])
		return false
	var payload: Dictionary = {
		"ok": errors.is_empty(),
		"scene": scene_path,
		"snapshots": snapshots,
		"steps": step_results,
		"errors": errors,
	}
	file.store_string(JSON.stringify(payload, "\t"))
	file.close()
	return true
