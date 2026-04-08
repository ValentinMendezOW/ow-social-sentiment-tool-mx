/**
 * Co-Mention Drill Down — 4-layer cascading tree.
 * Each layer's data is loaded lazily based on parent selections.
 */
import { useEffect, useState, useCallback } from 'react'
import { Card, Spin, Select, Space, Tag, Empty, Button } from 'antd'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'

const LAYER_OPTIONS = [
  { value: 'words', label: 'Organic Words' },
  { value: 'phrases', label: 'Organic Phrases' },
  { value: 'topics', label: 'Pre-defined Topics' },
]

const LAYER_COLORS = ['#d4a843', '#4a90d9', '#5b8c5a', '#9b59b6']

function LayerColumn({ items, loading, color, selected, onSelect }) {
  if (loading) return <div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>
  if (!items?.length) return <Empty description="No co-occurring items" style={{ padding: 20 }} />

  return (
    <div style={{ maxHeight: 550, overflowY: 'auto' }}>
      {items.map(item => {
        const isSelected = selected?.value === item.value
        return (
          <div key={item.value}
            onClick={() => onSelect(item)}
            style={{
              padding: '8px 12px', marginBottom: 4, borderRadius: 4, cursor: 'pointer',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              background: isSelected ? color : '#fafafa',
              color: isSelected ? '#fff' : '#333',
              border: `1px solid ${isSelected ? color : '#eee'}`,
              fontWeight: isSelected ? 600 : 400,
              transition: 'all 0.15s',
            }}>
            <span style={{ fontSize: 13 }}>{item.value}</span>
            <Tag style={{ background: isSelected ? 'rgba(255,255,255,0.3)' : undefined }}>{item.count}</Tag>
          </div>
        )
      })}
    </div>
  )
}

export default function CoMentionDrilldown() {
  const { filters, projectId, runId } = useOutletContext()
  const [layerTypes, setLayerTypes] = useState(['words', 'topics', 'phrases', 'words'])
  const [layers, setLayers] = useState([[], [], [], []])
  const [loading, setLoading] = useState([false, false, false, false])
  const [selected, setSelected] = useState([null, null, null, null])

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})

  const openDrawer = useCallback((title, fp) => {
    setDrawerTitle(title); setDrawerFilters(fp); setDrawerOpen(true)
  }, [])

  const buildParentFilters = (upToLayer) => {
    const filters = []
    for (let i = 0; i < upToLayer; i++) {
      if (selected[i]) filters.push({ type: layerTypes[i], value: selected[i].value })
    }
    return filters
  }

  const loadLayer = useCallback((layerIdx) => {
    const parentFilters = buildParentFilters(layerIdx)
    setLoading(prev => { const n = [...prev]; n[layerIdx] = true; return n })
    api.get('/analysis/comention-drilldown', {
      params: {
        project_id: projectId,
        layer_type: layerTypes[layerIdx],
        parent_filters: parentFilters.length ? JSON.stringify(parentFilters) : undefined,
        limit: 30, min_count: 3,
        ...(runId ? { run_id: runId } : {}),
      }
    }).then(r => {
      setLayers(prev => { const n = [...prev]; n[layerIdx] = Array.isArray(r.data) ? r.data : []; return n })
      setLoading(prev => { const n = [...prev]; n[layerIdx] = false; return n })
    }).catch(() => {
      setLayers(prev => { const n = [...prev]; n[layerIdx] = []; return n })
      setLoading(prev => { const n = [...prev]; n[layerIdx] = false; return n })
    })
  }, [layerTypes, selected, runId])

  // Load layer 0 on mount / type change
  useEffect(() => { if (projectId) loadLayer(0) }, [layerTypes[0], projectId])

  const handleSelect = (layerIdx, item) => {
    const newSelected = [...selected]
    // If clicking the already-selected item, open drawer
    if (newSelected[layerIdx]?.value === item.value) {
      const parentFilters = buildParentFilters(layerIdx)
      parentFilters.push({ type: layerTypes[layerIdx], value: item.value })
      const fp = {}
      for (const f of parentFilters) {
        if (f.type === 'words') fp.word = f.value
        else if (f.type === 'phrases') fp.phrase = f.value
        else fp.topic_name = f.value
      }
      openDrawer(`Drill Down: ${parentFilters.map(f => f.value).join(' → ')}`, fp)
      return
    }

    newSelected[layerIdx] = item
    // Clear downstream
    for (let i = layerIdx + 1; i < 4; i++) {
      newSelected[i] = null
    }
    setSelected(newSelected)

    // Load next layer
    if (layerIdx < 3) {
      // Need to wait for state update, so we do it imperatively
      setTimeout(() => loadLayer(layerIdx + 1), 50)
    }
  }

  const handleTypeChange = (layerIdx, newType) => {
    const newTypes = [...layerTypes]
    newTypes[layerIdx] = newType
    setLayerTypes(newTypes)
    // Clear this layer and downstream
    const newSelected = [...selected]
    const newLayers = [...layers]
    for (let i = layerIdx; i < 4; i++) {
      newSelected[i] = null
      newLayers[i] = []
    }
    setSelected(newSelected)
    setLayers(newLayers)
  }

  return (
    <Spin spinning={false}>
      <div style={{ marginBottom: 16, fontWeight: 600, fontSize: 16 }}>Co-Mention Drill Down</div>

      <Card size="small">
        <div style={{ marginBottom: 12, fontSize: 13, color: '#888' }}>
          Click an item to drill deeper. Click a selected item again to view its posts.
        </div>
        <div style={{ display: 'flex', gap: 12 }}>
          {[0, 1, 2, 3].map(i => (
            <div key={i} style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                <Select value={layerTypes[i]} onChange={v => handleTypeChange(i, v)}
                  style={{ flex: 1 }} size="small" options={LAYER_OPTIONS} />
                {i > 0 && !selected[i - 1] && (
                  <Tag color="default" style={{ fontSize: 11 }}>Select Layer {i}</Tag>
                )}
              </div>
              {(i === 0 || selected[i - 1]) && (
                <LayerColumn
                  items={layers[i]} loading={loading[i]}
                  color={LAYER_COLORS[i]} selected={selected[i]}
                  onSelect={item => handleSelect(i, item)}
                />
              )}
            </div>
          ))}
        </div>
      </Card>

      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
