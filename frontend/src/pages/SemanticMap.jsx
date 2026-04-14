import { useEffect, useState, useMemo, useCallback } from 'react'
import { Row, Col, Card, Spin, Select, Space, Button, Tag, Radio, Drawer, Typography, Slider, Empty, message, InputNumber } from 'antd'
import { ThunderboltOutlined, ReloadOutlined, InfoCircleOutlined } from '@ant-design/icons'
import { useOutletContext } from 'react-router-dom'
import createPlotlyComponent from 'react-plotly.js/factory'
import Plotly from 'plotly.js/lib/core'
import Scatter3d from 'plotly.js/lib/scatter3d'
Plotly.register([Scatter3d])
const Plot = createPlotlyComponent(Plotly)
import api from '../api/client'

const { Text, Paragraph } = Typography

// Sentiment → color (red to green gradient)
function scoreToColor(score) {
  if (score >= 0) {
    const g = Math.round(180 + 75 * score)
    return `rgb(${Math.round(80 - 80 * score)}, ${g}, ${Math.round(80 - 80 * score)})`
  } else {
    const r = Math.round(180 + 75 * Math.abs(score))
    return `rgb(${r}, ${Math.round(80 + 80 * (1 + score))}, ${Math.round(80 + 80 * (1 + score))})`
  }
}

// Marker symbol map for entities (Plotly 3D supports limited set)
const MARKER_SYMBOLS = ['circle', 'square', 'diamond', 'cross', 'x', 'circle-open', 'square-open', 'diamond-open']

export default function SemanticMap() {
  const { projectId, runId, project } = useOutletContext()

  // Build status
  const [status, setStatus] = useState(null)
  const [building, setBuilding] = useState(false)
  const [buildingUmap, setBuildingUmap] = useState(false)

  // Data
  const [data, setData] = useState(null)     // { points, total_items, sampled, filters }
  const [loading, setLoading] = useState(false)

  // Filters
  const [sourceLevel, setSourceLevel] = useState('all')  // 'post' or 'all' (posts+comments)
  const [selectedEntities, setSelectedEntities] = useState([])
  const [selectedSubreddits, setSelectedSubreddits] = useState([])
  const [selectedTopics, setSelectedTopics] = useState([])

  // Entity → marker shape assignments
  const [entityShapes, setEntityShapes] = useState({})  // entity → true (use unique shape) or false (default circle)
  const [shapeMode, setShapeMode] = useState(false)  // whether to use shapes

  // Build params
  const [minAbsScore, setMinAbsScore] = useState(0.5)
  const [includeComments, setIncludeComments] = useState(true)
  const [sampleSize, setSampleSize] = useState(2000)

  // Detail drawer
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerPoint, setDrawerPoint] = useState(null)

  // Check status on mount
  useEffect(() => {
    if (!runId) return
    api.get('/jobs/semantic-map/status', { params: { run_id: runId } })
      .then(r => setStatus(r.data))
      .catch(() => setStatus(null))
  }, [runId])

  // Auto-load data if UMAP already built
  useEffect(() => {
    if (status?.has_umap) loadData()
  }, [status?.has_umap])

  const loadData = useCallback(() => {
    if (!runId) return
    setLoading(true)
    api.get('/jobs/semantic-map/data', { params: { run_id: runId, sample: sampleSize } })
      .then(r => {
        setData(r.data)
        // Auto-select all entities
        if (r.data?.filters?.entities) setSelectedEntities(r.data.filters.entities)
      })
      .catch(() => message.error('Failed to load semantic map data'))
      .finally(() => setLoading(false))
  }, [runId, sampleSize])

  const handleBuild = async () => {
    if (!runId || !projectId) return
    setBuilding(true)
    try {
      const r = await api.post('/jobs/semantic-map/build-embeddings', {
        project_id: projectId, run_id: runId,
        min_abs_score: minAbsScore,
        include_comments: includeComments,
        max_items: 5000,
      }, { timeout: 300000 })
      message.success(`Embedded ${r.data.items} items`)

      // Auto-run UMAP
      setBuildingUmap(true)
      const u = await api.post('/jobs/semantic-map/build-umap', {
        run_id: runId,
      }, { timeout: 120000 })
      message.success(`UMAP projection complete (${u.data.items} points)`)

      setStatus({ has_embeddings: true, has_umap: true, n_items: r.data.items })
    } catch (e) {
      message.error(e.response?.data?.detail || 'Build failed')
    } finally {
      setBuilding(false)
      setBuildingUmap(false)
    }
  }

  // Filter points
  const filteredPoints = useMemo(() => {
    if (!data?.points) return []
    return data.points.filter(p => {
      if (selectedEntities.length > 0 && !selectedEntities.includes(p.entity)) return false
      if (selectedSubreddits.length > 0 && !selectedSubreddits.includes(p.subreddit)) return false
      if (selectedTopics.length > 0 && !p.topics.some(t => selectedTopics.includes(t))) return false
      if (sourceLevel === 'post' && p.source_type === 'comment') return false
      return true
    })
  }, [data, selectedEntities, selectedSubreddits, selectedTopics, sourceLevel])

  // Build entity → shape map
  const entityShapeMap = useMemo(() => {
    if (!data?.filters?.entities) return {}
    const map = {}
    data.filters.entities.forEach((ent, i) => {
      map[ent] = MARKER_SYMBOLS[i % MARKER_SYMBOLS.length]
    })
    return map
  }, [data?.filters?.entities])

  // Build Plotly traces (one per entity for legend + shapes)
  const plotTraces = useMemo(() => {
    if (!filteredPoints.length) return []

    // Group by entity
    const byEntity = {}
    filteredPoints.forEach(p => {
      if (!byEntity[p.entity]) byEntity[p.entity] = []
      byEntity[p.entity].push(p)
    })

    return Object.entries(byEntity).map(([entity, points]) => ({
      type: 'scatter3d',
      mode: 'markers',
      name: entity,
      x: points.map(p => p.x),
      y: points.map(p => p.y),
      z: points.map(p => p.z),
      text: points.map(p =>
        `<b>${p.entity}</b><br>Score: ${p.score}<br>${p.sentiment}<br>r/${p.subreddit}<br>${p.context.slice(0, 120)}...`
      ),
      hoverinfo: 'text',
      customdata: points.map((p, i) => i),
      marker: {
        size: 3.5,
        symbol: shapeMode ? (entityShapeMap[entity] || 'circle') : 'circle',
        color: points.map(p => scoreToColor(p.score)),
        opacity: 0.85,
        line: { width: 0.3, color: '#333' },
      },
    }))
  }, [filteredPoints, shapeMode, entityShapeMap])

  const plotLayout = useMemo(() => ({
    autosize: true,
    height: 700,
    margin: { l: 0, r: 0, b: 0, t: 30 },
    paper_bgcolor: '#fafafa',
    scene: {
      xaxis: { title: 'UMAP-1', showgrid: true, gridcolor: '#eee', zeroline: false },
      yaxis: { title: 'UMAP-2', showgrid: true, gridcolor: '#eee', zeroline: false },
      zaxis: { title: 'UMAP-3', showgrid: true, gridcolor: '#eee', zeroline: false },
      bgcolor: '#fafafa',
    },
    legend: { x: 1, y: 1, font: { size: 11 } },
    title: { text: 'Semantic Sentiment Map', font: { size: 14 } },
  }), [])

  // Handle clicking a point
  const handlePlotClick = useCallback((event) => {
    if (!event?.points?.length) return
    const pt = event.points[0]
    const traceName = pt.data.name  // entity name
    const pointIdx = pt.pointIndex

    // Find the actual data point
    const entityPoints = filteredPoints.filter(p => p.entity === traceName)
    const clicked = entityPoints[pointIdx]
    if (clicked) {
      setDrawerPoint(clicked)
      setDrawerOpen(true)
    }
  }, [filteredPoints])

  return (
    <Spin spinning={loading || building || buildingUmap}>
      {/* Header */}
      <Row gutter={16} align="middle" style={{ marginBottom: 16 }}>
        <Col>
          <span style={{ fontWeight: 600, fontSize: 16 }}>Semantic Sentiment Map</span>
        </Col>
        <Col flex="auto" />
        {!status?.has_umap && (
          <Col>
            <Space>
              <Text type="secondary" style={{ fontSize: 11 }}>Min |score|:</Text>
              <Slider min={0.3} max={0.8} step={0.05} value={minAbsScore}
                onChange={setMinAbsScore} style={{ width: 100 }} />
              <Text style={{ fontSize: 11, width: 30 }}>{minAbsScore}</Text>
              <Radio.Group value={includeComments} onChange={e => setIncludeComments(e.target.value)} size="small">
                <Radio.Button value={false}>Posts only</Radio.Button>
                <Radio.Button value={true}>Posts + Comments</Radio.Button>
              </Radio.Group>
              <Button type="primary" icon={<ThunderboltOutlined />}
                loading={building || buildingUmap}
                onClick={handleBuild}>
                {building ? 'Embedding...' : buildingUmap ? 'Running UMAP...' : 'Build Semantic Map'}
              </Button>
            </Space>
          </Col>
        )}
      </Row>

      {/* Status / info */}
      {status && !status.has_umap && (
        <Card size="small" style={{ marginBottom: 16 }}>
          <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 0 }}>
            <InfoCircleOutlined style={{ marginRight: 4 }} />
            This feature embeds all high-sentiment items (|score| ≥ {minAbsScore}) using Ada embeddings,
            then projects them into 3D via UMAP for visual exploration.
            Click "Build Semantic Map" to generate embeddings and the 3D projection.
          </Paragraph>
        </Card>
      )}

      {/* Filters + controls (when data loaded) */}
      {data && (
        <Row gutter={[16, 8]} style={{ marginBottom: 12 }}>
          <Col>
            <Space>
              <Text type="secondary" style={{ fontSize: 11 }}>Source:</Text>
              <Radio.Group value={sourceLevel} onChange={e => setSourceLevel(e.target.value)} size="small">
                <Radio.Button value="all">All</Radio.Button>
                <Radio.Button value="post">Posts only</Radio.Button>
              </Radio.Group>
            </Space>
          </Col>
          <Col>
            <Space>
              <Text type="secondary" style={{ fontSize: 11 }}>Entities:</Text>
              <Select mode="multiple" value={selectedEntities} onChange={setSelectedEntities}
                style={{ minWidth: 250 }} maxTagCount={3} allowClear placeholder="All entities"
                options={(data.filters?.entities || []).map(e => ({ label: e, value: e }))} />
            </Space>
          </Col>
          <Col>
            <Space>
              <Text type="secondary" style={{ fontSize: 11 }}>Subreddits:</Text>
              <Select mode="multiple" value={selectedSubreddits} onChange={setSelectedSubreddits}
                style={{ minWidth: 200 }} maxTagCount={2} allowClear placeholder="All"
                options={(data.filters?.subreddits || []).map(s => ({ label: `r/${s}`, value: s }))} />
            </Space>
          </Col>
          <Col>
            <Space>
              <Text type="secondary" style={{ fontSize: 11 }}>Topics:</Text>
              <Select mode="multiple" value={selectedTopics} onChange={setSelectedTopics}
                style={{ minWidth: 200 }} maxTagCount={2} allowClear placeholder="All"
                options={(data.filters?.topics || []).map(t => ({ label: t, value: t }))} />
            </Space>
          </Col>
          <Col>
            <Button size="small" icon={<ReloadOutlined />} onClick={() => {
              setSelectedEntities(data.filters?.entities || [])
              setSelectedSubreddits([])
              setSelectedTopics([])
              setSourceLevel('all')
            }}>Reset</Button>
          </Col>
          <Col>
            <Space>
              <Text type="secondary" style={{ fontSize: 11 }}>Entity shapes:</Text>
              <Radio.Group value={shapeMode} onChange={e => setShapeMode(e.target.value)} size="small">
                <Radio.Button value={false}>Off</Radio.Button>
                <Radio.Button value={true}>On</Radio.Button>
              </Radio.Group>
            </Space>
          </Col>
          <Col flex="auto" style={{ textAlign: 'right' }}>
            <Space>
              <Tag>{filteredPoints.length.toLocaleString()} points shown</Tag>
              {data.total_items > data.sampled && (
                <Tag color="orange">{data.total_items.toLocaleString()} total, sampled {data.sampled.toLocaleString()}</Tag>
              )}
              <Text type="secondary" style={{ fontSize: 11 }}>Sample:</Text>
              <InputNumber size="small" min={500} max={5000} step={500} value={sampleSize}
                onChange={v => setSampleSize(v || 2000)} style={{ width: 70 }} />
              <Button size="small" onClick={loadData}>Reload</Button>
            </Space>
          </Col>
        </Row>
      )}

      {/* 3D Plot */}
      {data && filteredPoints.length > 0 ? (
        <Card size="small" bodyStyle={{ padding: 0 }}>
          <Plot
            data={plotTraces}
            layout={plotLayout}
            config={{ responsive: true, displayModeBar: true, scrollZoom: true }}
            style={{ width: '100%', height: 700 }}
            onClick={handlePlotClick}
          />
          {/* Legend / shape guide */}
          {shapeMode && (
            <div style={{ padding: '8px 16px', borderTop: '1px solid #f0f0f0' }}>
              <Text type="secondary" style={{ fontSize: 11 }}>Shape legend: </Text>
              {Object.entries(entityShapeMap).filter(([e]) => selectedEntities.includes(e)).map(([ent, shape]) => (
                <Tag key={ent} style={{ fontSize: 10 }}>{shape} = {ent}</Tag>
              ))}
            </div>
          )}
          <div style={{ padding: '4px 16px 8px', borderTop: shapeMode ? 'none' : '1px solid #f0f0f0' }}>
            <Text type="secondary" style={{ fontSize: 11 }}>
              Color: <span style={{ color: '#ff4d4f' }}>■</span> negative → <span style={{ color: '#ccc' }}>■</span> neutral → <span style={{ color: '#52c41a' }}>■</span> positive.
              Click any point to see details. Drag to rotate, scroll to zoom.
            </Text>
          </div>
        </Card>
      ) : data && filteredPoints.length === 0 ? (
        <Card size="small">
          <Empty description="No points match the current filters" />
        </Card>
      ) : null}

      {/* Rebuild button when data already exists */}
      {status?.has_umap && (
        <div style={{ marginTop: 12 }}>
          <Space>
            <Text type="secondary" style={{ fontSize: 11 }}>Rebuild with different settings:</Text>
            <Slider min={0.3} max={0.8} step={0.05} value={minAbsScore}
              onChange={setMinAbsScore} style={{ width: 100 }} />
            <Text style={{ fontSize: 11, width: 30 }}>{minAbsScore}</Text>
            <Radio.Group value={includeComments} onChange={e => setIncludeComments(e.target.value)} size="small">
              <Radio.Button value={false}>Posts only</Radio.Button>
              <Radio.Button value={true}>Posts + Comments</Radio.Button>
            </Radio.Group>
            <Button icon={<ThunderboltOutlined />} loading={building || buildingUmap}
              onClick={handleBuild} size="small">Rebuild</Button>
          </Space>
        </div>
      )}

      {/* Detail drawer */}
      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} width={500}
        title={drawerPoint ? `${drawerPoint.entity} — ${drawerPoint.sentiment}` : 'Point Detail'}>
        {drawerPoint && (
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            <div>
              <Text strong>Entity: </Text>
              <Text>{drawerPoint.entity}</Text>
            </div>
            <div>
              <Text strong>Score: </Text>
              <Text style={{ color: drawerPoint.score >= 0 ? '#52c41a' : '#ff4d4f', fontWeight: 600 }}>
                {drawerPoint.score?.toFixed(3)}
              </Text>
              <Tag color={drawerPoint.score >= 0 ? 'green' : 'red'} style={{ marginLeft: 8 }}>
                {drawerPoint.sentiment}
              </Tag>
            </div>
            <div>
              <Text strong>Source: </Text>
              <Tag>{drawerPoint.source_type}</Tag>
              {drawerPoint.subreddit && <Tag>r/{drawerPoint.subreddit}</Tag>}
            </div>
            <div>
              <Text strong>Context:</Text>
              <Paragraph style={{ fontSize: 13, marginTop: 4, whiteSpace: 'pre-wrap' }}>
                {drawerPoint.context}
              </Paragraph>
            </div>
            {drawerPoint.tags?.length > 0 && (
              <div>
                <Text strong>Tags: </Text>
                {drawerPoint.tags.map(t => <Tag key={t} style={{ fontSize: 10 }}>{t}</Tag>)}
              </div>
            )}
            {drawerPoint.topics?.length > 0 && (
              <div>
                <Text strong>Topics: </Text>
                {drawerPoint.topics.map(t => <Tag key={t} color="blue" style={{ fontSize: 10 }}>{t}</Tag>)}
              </div>
            )}
            {drawerPoint.source_url && (
              <div>
                <a href={drawerPoint.source_url} target="_blank" rel="noreferrer">View original thread</a>
              </div>
            )}
          </Space>
        )}
      </Drawer>
    </Spin>
  )
}
