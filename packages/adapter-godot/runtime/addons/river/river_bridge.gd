extends Node
## Lightweight local JSON-RPC 2.0 debug bridge over TCP (127.0.0.1).
## Inactive unless the RIVER_BRIDGE_PORT environment variable is set to a valid TCP port (1..65535),
## so production builds open zero sockets and incur zero per-frame work.

const ENV_PORT_KEY: String = "RIVER_BRIDGE_PORT"
const BIND_HOST: String = "127.0.0.1"
const MAX_BUFFER_BYTES: int = 1048576

var _server: TCPServer = null
var _peers: Array[StreamPeerTCP] = []
var _buffers: Array[String] = []


func _ready() -> void:
	var port_raw: String = OS.get_environment(ENV_PORT_KEY).strip_edges()
	if port_raw.is_empty() or not port_raw.is_valid_int():
		set_process(false)
		return
	var port: int = port_raw.to_int()
	if port < 1 or port > 65535:
		set_process(false)
		return
	var srv: TCPServer = TCPServer.new()
	var err: Error = srv.listen(port, BIND_HOST)
	if err != OK:
		push_warning("RiverBridge: failed to listen on %s:%d (%s)" % [BIND_HOST, port, error_string(err)])
		set_process(false)
		return
	_server = srv
	set_process(true)


func _exit_tree() -> void:
	for peer: StreamPeerTCP in _peers:
		peer.disconnect_from_host()
	_peers.clear()
	_buffers.clear()
	if _server != null:
		_server.stop()
		_server = null


func _process(_delta: float) -> void:
	if _server == null:
		return
	while _server.is_connection_available():
		var client: StreamPeerTCP = _server.take_connection()
		if client != null:
			_peers.append(client)
			_buffers.append("")

	var idx: int = _peers.size() - 1
	while idx >= 0:
		var peer: StreamPeerTCP = _peers[idx]
		peer.poll()
		var status: StreamPeerTCP.Status = peer.get_status()
		if status == StreamPeerTCP.STATUS_NONE or status == StreamPeerTCP.STATUS_ERROR:
			peer.disconnect_from_host()
			_peers.remove_at(idx)
			_buffers.remove_at(idx)
			idx -= 1
			continue
		if status == StreamPeerTCP.STATUS_CONNECTED:
			var avail: int = peer.get_available_bytes()
			if avail > 0:
				if _buffers[idx].length() + avail > MAX_BUFFER_BYTES:
					peer.disconnect_from_host()
					_peers.remove_at(idx)
					_buffers.remove_at(idx)
					idx -= 1
					continue
				var chunk: String = peer.get_utf8_string(avail)
				_buffers[idx] = _buffers[idx] + chunk
				_drain_buffer(idx)
		idx -= 1


func _drain_buffer(idx: int) -> void:
	var buf: String = _buffers[idx]
	while true:
		var nl: int = buf.find("\n")
		if nl == -1:
			break
		var line: String = buf.substr(0, nl).strip_edges()
		buf = buf.substr(nl + 1)
		if not line.is_empty():
			var response: Dictionary = _handle_line(line)
			var payload: PackedByteArray = (JSON.stringify(response) + "\n").to_utf8_buffer()
			_peers[idx].put_data(payload)
	_buffers[idx] = buf


func _handle_line(line: String) -> Dictionary:
	var parsed: Variant = JSON.parse_string(line)
	if not (parsed is Dictionary):
		return _rpc_error(null, -32700, "Parse error: expected JSON object")
	var req: Dictionary = parsed as Dictionary
	var req_id: Variant = req.get("id", null)
	var method_name: String = str(req.get("method", ""))
	var params: Dictionary = req.get("params", {}) as Dictionary if req.get("params", {}) is Dictionary else {}

	if method_name == "ping":
		var tree: SceneTree = get_tree()
		var cur_scene: Node = tree.current_scene if tree != null else null
		var scene_file: String = cur_scene.scene_file_path if cur_scene != null else ""
		var ver: Dictionary = Engine.get_version_info()
		return _rpc_ok(req_id, {
			"ok": true,
			"engine": "godot",
			"version": str(ver.get("string", "")),
			"scene": scene_file,
		})

	if method_name == "scene_tree":
		var base: Node = _resolve_root(str(params.get("root", "")))
		if base == null:
			return _rpc_error(req_id, -32001, "Target root node not found")
		var watch: Dictionary = params.get("watch", {}) as Dictionary if params.get("watch", {}) is Dictionary else {}
		var nodes: Array[Dictionary] = []
		_collect_nodes(base, base, watch, nodes)
		return _rpc_ok(req_id, { "nodes": nodes })

	if method_name == "get_prop":
		var node_path: String = str(params.get("node", "."))
		var prop_name: String = str(params.get("prop", ""))
		if prop_name.is_empty():
			return _rpc_error(req_id, -32602, "get_prop requires params.prop")
		var target: Node = _resolve_node(node_path)
		if target == null:
			return _rpc_error(req_id, -32001, "Node not found: %s" % node_path)
		return _rpc_ok(req_id, { "value": _serialize_value(target.get(prop_name)) })

	if method_name == "set_prop":
		var node_path: String = str(params.get("node", "."))
		var prop_name: String = str(params.get("prop", ""))
		if prop_name.is_empty():
			return _rpc_error(req_id, -32602, "set_prop requires params.prop")
		var target: Node = _resolve_node(node_path)
		if target == null:
			return _rpc_error(req_id, -32001, "Node not found: %s" % node_path)
		var existing: Variant = target.get(prop_name)
		var coerced: Variant = _coerce_value(params.get("value"), existing)
		target.set(prop_name, coerced)
		return _rpc_ok(req_id, { "ok": true, "value": _serialize_value(target.get(prop_name)) })

	if method_name == "press_action":
		var action_name: String = str(params.get("action", ""))
		if action_name.is_empty():
			return _rpc_error(req_id, -32602, "press_action requires params.action")
		var strength: float = float(params.get("strength", 1.0))
		var ev: InputEventAction = InputEventAction.new()
		ev.action = StringName(action_name)
		ev.pressed = true
		ev.strength = strength
		Input.parse_input_event(ev)
		Input.action_press(StringName(action_name), strength)
		return _rpc_ok(req_id, { "ok": true })

	if method_name == "release_action":
		var action_name: String = str(params.get("action", ""))
		if action_name.is_empty():
			return _rpc_error(req_id, -32602, "release_action requires params.action")
		var ev: InputEventAction = InputEventAction.new()
		ev.action = StringName(action_name)
		ev.pressed = false
		ev.strength = 0.0
		Input.parse_input_event(ev)
		Input.action_release(StringName(action_name))
		return _rpc_ok(req_id, { "ok": true })

	return _rpc_error(req_id, -32601, "Method not found: %s" % method_name)


func _rpc_ok(req_id: Variant, result: Variant) -> Dictionary:
	return { "jsonrpc": "2.0", "id": req_id, "result": result }


func _rpc_error(req_id: Variant, code: int, message: String) -> Dictionary:
	return { "jsonrpc": "2.0", "id": req_id, "error": { "code": code, "message": message } }


func _resolve_root(root_path: String) -> Node:
	var tree: SceneTree = get_tree()
	if tree == null:
		return null
	if root_path.is_empty() or root_path == ".":
		return tree.current_scene if tree.current_scene != null else tree.root
	if tree.current_scene != null:
		var under_scene: Node = tree.current_scene.get_node_or_null(NodePath(root_path))
		if under_scene != null:
			return under_scene
	return tree.root.get_node_or_null(NodePath(root_path))


func _resolve_node(node_path: String) -> Node:
	var tree: SceneTree = get_tree()
	if tree == null:
		return null
	var base: Node = tree.current_scene if tree.current_scene != null else tree.root
	if node_path.is_empty() or node_path == ".":
		return base
	var found: Node = base.get_node_or_null(NodePath(node_path))
	if found != null:
		return found
	return tree.root.get_node_or_null(NodePath(node_path))


func _collect_nodes(base: Node, node: Node, watch: Dictionary, out: Array[Dictionary]) -> void:
	var rel_path: String = "." if node == base else String(base.get_path_to(node))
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

	if watch.has(rel_path) and watch[rel_path] is Array:
		var props: Dictionary = {}
		for prop_item: Variant in (watch[rel_path] as Array):
			var prop_str: String = str(prop_item)
			props[prop_str] = _serialize_value(node.get(prop_str))
		entry["props"] = props

	out.append(entry)
	for child: Node in node.get_children():
		_collect_nodes(base, child, watch, out)


func _coerce_value(val: Variant, existing: Variant) -> Variant:
	if val is Dictionary:
		var d: Dictionary = val as Dictionary
		var t: String = str(d.get("$type", ""))
		if t == "Vector2" or (existing is Vector2 and d.has("x") and d.has("y")):
			return Vector2(float(d.get("x", 0.0)), float(d.get("y", 0.0)))
		if t == "Vector2i" or (existing is Vector2i and d.has("x") and d.has("y")):
			return Vector2i(int(d.get("x", 0)), int(d.get("y", 0)))
		if t == "Vector3" or (existing is Vector3 and d.has("x") and d.has("y") and d.has("z")):
			return Vector3(float(d.get("x", 0.0)), float(d.get("y", 0.0)), float(d.get("z", 0.0)))
		if t == "Color":
			return Color(float(d.get("r", 0.0)), float(d.get("g", 0.0)), float(d.get("b", 0.0)), float(d.get("a", 1.0)))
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
