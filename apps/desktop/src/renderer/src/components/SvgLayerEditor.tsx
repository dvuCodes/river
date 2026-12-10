import { applySvgEdits, parseSvgDocument } from "@river/core/svg-layers"
import { useMemo } from "react"

const QUICK_FONTS = ["Orbitron", "Press Start 2P", "Silkscreen", "Rajdhani", "Space Grotesk", "monospace", "sans-serif"]

export function SvgLayerEditor(props: {
  svg: string
  dirty: boolean
  saving: boolean
  onChange(nextSvg: string): void
  onSave(): void
  onReset(): void
}) {
  const { svg, dirty, saving, onChange, onSave, onReset } = props
  const doc = useMemo(() => parseSvgDocument(svg), [svg])

  const toggleLayer = (id: string, visible: boolean) => {
    onChange(applySvgEdits(svg, { layerVisibility: { [id]: !visible } }))
  }

  const moveLayer = (index: number, delta: -1 | 1) => {
    const ids = doc.layers.map((l) => l.id)
    const target = index + delta
    if (target < 0 || target >= ids.length) return
    const next = [...ids]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved!)
    onChange(applySvgEdits(svg, { layerOrder: next }))
  }

  const remapColor = (from: string, to: string) => {
    if (!to || from.toLowerCase() === to.toLowerCase()) return
    onChange(applySvgEdits(svg, { colorMap: { [from]: to } }))
  }

  const editText = (index: number, patch: { text?: string; fontFamily?: string; fill?: string; fontSize?: string }) => {
    onChange(applySvgEdits(svg, { textEdits: { [index]: patch } }))
  }

  const copySvg = () => {
    void navigator.clipboard?.writeText(svg)
  }

  return (
    <div className="svg-editor">
      <div className="svg-editor-head">
        <span>
          {doc.layers.length} {doc.layers.length === 1 ? "layer" : "layers"} · {doc.texts.length} live {doc.texts.length === 1 ? "text" : "texts"}
        </span>
        <div className="svg-editor-actions">
          <button type="button" className="btn" onClick={copySvg} title="Copy SVG markup to clipboard">
            Copy SVG
          </button>
          {dirty && (
            <button type="button" className="btn" disabled={saving} onClick={onReset}>
              Reset
            </button>
          )}
          <button type="button" className="btn btn-primary" disabled={saving || !dirty} onClick={onSave}>
            {saving ? "Saving…" : "Save edits"}
          </button>
        </div>
      </div>

      <section className="studio-section">
        <h4>Editable layers (&lt;g&gt;)</h4>
        {doc.layers.length === 0 ? (
          <p className="studio-hint">No top-level &lt;g&gt; groups found in this SVG. Generate with SVG Layered format to split elements into layers.</p>
        ) : (
          <ul className="svg-layer-list">
            {[...doc.layers].reverse().map((layer, revIdx) => {
              const realIdx = doc.layers.length - 1 - revIdx
              return (
                <li key={layer.id} className={layer.visible ? "svg-layer-row" : "svg-layer-row is-hidden"}>
                  <button
                    type="button"
                    className="icon-btn"
                    title={layer.visible ? "Hide layer" : "Show layer"}
                    onClick={() => toggleLayer(layer.id, layer.visible)}
                  >
                    {layer.visible ? "●" : "○"}
                  </button>
                  <div className="svg-layer-meta">
                    <span className="svg-layer-name">{layer.label}</span>
                    <span className="svg-layer-sub mono">
                      #{layer.id} · {layer.elementCount} shapes
                    </span>
                  </div>
                  <div className="svg-layer-dots">
                    {layer.colors.slice(0, 4).map((c) => (
                      <span key={c} className="swatch-dot" style={{ background: c }} title={c} />
                    ))}
                  </div>
                  <div className="svg-layer-order">
                    <button
                      type="button"
                      className="icon-btn"
                      title="Bring forward"
                      disabled={realIdx >= doc.layers.length - 1}
                      onClick={() => moveLayer(realIdx, 1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title="Send backward"
                      disabled={realIdx <= 0}
                      onClick={() => moveLayer(realIdx, -1)}
                    >
                      ↓
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className="studio-section">
        <h4>Live editable text (&lt;text&gt;)</h4>
        {doc.texts.length === 0 ? (
          <p className="studio-hint">No &lt;text&gt; nodes in this SVG. Include labels or UI copy in your prompt to edit text with zero re-generation.</p>
        ) : (
          <div className="svg-text-list">
            {doc.texts.map((node) => (
              <div key={node.index} className="svg-text-card">
                <label className="field">
                  <span>Text #{node.index + 1}{node.id ? ` (#${node.id})` : ""}</span>
                  <input
                    type="text"
                    value={node.text}
                    onChange={(e) => editText(node.index, { text: e.target.value })}
                  />
                </label>
                <div className="svg-text-grid">
                  <label className="field">
                    <span>Font</span>
                    <input
                      type="text"
                      list="river-svg-fonts"
                      value={node.fontFamily ?? ""}
                      placeholder="Orbitron"
                      onChange={(e) => editText(node.index, { fontFamily: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>Size</span>
                    <input
                      type="text"
                      value={node.fontSize ?? ""}
                      placeholder="24"
                      onChange={(e) => editText(node.index, { fontSize: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>Color</span>
                    <input
                      type="color"
                      value={node.fill && /^#[0-9a-f]{6}$/i.test(node.fill) ? node.fill : "#ffffff"}
                      onChange={(e) => editText(node.index, { fill: e.target.value })}
                    />
                  </label>
                </div>
              </div>
            ))}
            <datalist id="river-svg-fonts">
              {QUICK_FONTS.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </div>
        )}
      </section>

      <section className="studio-section">
        <h4>Live palette swap</h4>
        {doc.colors.length === 0 ? (
          <p className="studio-hint">No HEX colors found in SVG markup.</p>
        ) : (
          <div className="svg-color-grid">
            {doc.colors.slice(0, 16).map((hex) => (
              <label key={hex} className="svg-color-chip" title={`Replace ${hex} across SVG`}>
                <input
                  type="color"
                  value={hex}
                  onChange={(e) => remapColor(hex, e.target.value)}
                />
                <span className="mono">{hex}</span>
              </label>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
