@tool
extends EditorPlugin

const AUTOLOAD_NAME: String = "RiverBridge"
const AUTOLOAD_PATH: String = "res://addons/river/river_bridge.gd"


func _enable_plugin() -> void:
	add_autoload_singleton(AUTOLOAD_NAME, AUTOLOAD_PATH)


func _disable_plugin() -> void:
	remove_autoload_singleton(AUTOLOAD_NAME)
