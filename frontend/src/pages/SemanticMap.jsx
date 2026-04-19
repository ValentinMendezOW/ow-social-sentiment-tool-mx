import { useEffect, useState, useMemo, useCallback } from 'react'
import { Row, Col, Card, Spin, Select, Space, Button, Tag, Radio, Drawer, Typography, Slider, Empty, message, InputNumber, Collapse, Table, Badge, Divider, Tooltip, Progress } from 'antd'
import { ThunderboltOutlined, ReloadOutlined, InfoCircleOutlined, ClusterOutlined } from '@ant-design/icons'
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

// Distinct cluster palette (up to 20 clusters + noise)
const CLUSTER_COLORS = [
  '#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd',
  '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf',
  '#aec7e8', '#ffbb78', '#98df8a', '#ff9896', '#c5b0d5',
  '#c49c94', '#f7b6d2', '#c7c7c7', '#dbdb8d', '#9edae5',
]
const NOISE_COLOR = '#cccccc'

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
  const [projectionMethod, setProjectionMethod] = useState('pca')  // 'pca' or 'tsne'
  const [perplexity, setPerplexity] = useState(30)

  // Detail drawer
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerPoint, setDrawerPoint] = useState(null)

  // Clustering
  const [clusterMode, setClusterMode] = useState(false)
  const [clusterMethod, setClusterMethod] = useState('dbscan')
  const [clusterK, setClusterK] = useState(8)
  const [clusterResult, setClusterResult] = useState(null)  // full response from /clusters
  const [pointLabels, setPointLabels] = useState(null)       // per-point cluster label
  const [clusterLoading, setClusterLoading] = useState(false)
  const [selectedCluster, setSelectedCluster] = useState(null)
  const [clusterDrawerOpen, setClusterDrawerOpen] = useState(false)

  // Check status on mount / run change — clear stale data first
  useEffect(() => {
    setData(null)
    setStatus(null)
    setSelectedEntities([])
    setSelectedSubreddits([])
    setSelectedTopics([])
    setClusterMode(false)
    setClusterResult(null)
    setPointLabels(null)
    if (!runId) return
    api.get('/jobs/semantic-map/status', { params: { run_id: runId } })
      .then(r => {
        setStatus(r.data)
        if (r.data?.projection_method) setProjectionMethod(r.data.projection_method)
      })
      .catch(() => setStatus(null))
  }, [runId])

  // Auto-load data if projection already built (fires after status loads for new run)
  useEffect(() => {
    if (status?.has_umap && runId) loadData()
  }, [status, runId])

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

  const fetchClusters = useCallback(async () => {
    if (!runId) return
    setClusterLoading(true)
    try {
      const params = { run_id: runId, method: clusterMethod, sample: sampleSize }
      if (clusterMethod === 'kmeans') params.k = clusterK
      const r = await api.get('/jobs/semantic-map/clusters', { params })
      setClusterResult(r.data)
      setPointLabels(r.data.point_labels)
      setClusterMode(true)
      message.success(`Found ${r.data.n_clusters} clusters${r.data.n_noise ? ` (${r.data.n_noise} noise)` : ''}`)
    } catch (e) {
      message.error(e.response?.data?.detail || 'Clustering failed')
    } finally {
      setClusterLoading(false)
    }
  }, [runId, sampleSize, clusterMethod, clusterK])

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
        method: projectionMethod,
        perplexity,
      }, { timeout: 120000 })
      message.success(`3D projection complete (${u.data.items} points)`)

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

  // Build Plotly traces – cluster mode vs sentiment mode
  const plotTraces = useMemo(() => {
    if (!filteredPoints.length) return []

    // Cluster mode: group by cluster label
    if (clusterMode && pointLabels && data?.points) {
      // Build a lookup: data.points index → cluster label
      // pointLabels maps 1:1 to data.points (same sampling)
      const dataPoints = data.points
      const byCluster = {}
      filteredPoints.forEach(p => {
        const globalIdx = dataPoints.indexOf(p)
        const label = globalIdx >= 0 && globalIdx < pointLabels.length ? pointLabels[globalIdx] : -1
        if (!byCluster[label]) byCluster[label] = []
        byCluster[label].push(p)
      })

      return Object.entries(byCluster).map(([labelStr, points]) => {
        const label = parseInt(labelStr)
        const clusterInfo = clusterResult?.clusters?.find(c => c.id === label)
        const clusterName = clusterInfo?.label || (label === -1 ? 'Noise' : `Cluster ${label + 1}`)
        const color = label === -1 ? NOISE_COLOR : CLUSTER_COLORS[label % CLUSTER_COLORS.length]
        return {
          type: 'scatter3d',
          mode: 'markers',
          name: clusterName,
          x: points.map(p => p.x),
          y: points.map(p => p.y),
          z: points.map(p => p.z),
          text: points.map(p =>
            `<b>${clusterName}</b><br>${p.entity} — ${p.score}<br>${p.context.slice(0, 120)}...`
          ),
          hoverinfo: 'text',
          customdata: points.map(() => label),
          marker: {
            size: 3.5,
            symbol: 'circle',
            color,
            opacity: 0.85,
            line: { width: 0.3, color: '#333' },
          },
        }
      })
    }

    // Default: group by entity, color by sentiment score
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
  }, [filteredPoints, shapeMode, entityShapeMap, clusterMode, pointLabels, data, clusterResult])

  const axisPrefix = status?.projection_method === 'tsne' ? 't-SNE' : 'PCA'
  const plotLayout = useMemo(() => ({
    autosize: true,
    height: 700,
    margin: { l: 0, r: 0, b: 0, t: 30 },
    paper_bgcolor: '#fafafa',
    scene: {
      xaxis: { title: `${axisPrefix}-1`, showgrid: true, gridcolor: '#eee', zeroline: false },
      yaxis: { title: `${axisPrefix}-2`, showgrid: true, gridcolor: '#eee', zeroline: false },
      zaxis: { title: `${axisPrefix}-3`, showgrid: true, gridcolor: '#eee', zeroline: false },
      bgcolor: '#fafafa',
    },
    legend: { x: 1, y: 1, font: { size: 11 } },
    title: { text: `Semantic Sentiment Map (${axisPrefix})`, font: { size: 14 } },
  }), [axisPrefix])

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
              <Radio.Group value={projectionMethod} onChange={e => setProjectionMethod(e.target.value)} size="small">
                <Radio.Button value="pca">PCA</Radio.Button>
                <Radio.Button value="tsne">t-SNE</Radio.Button>
              </Radio.Group>
              {projectionMethod === 'tsne' && (
                <>
                  <Text type="secondary" style={{ fontSize: 11 }}>Perplexity:</Text>
                  <InputNumber size="small" min={5} max={100} value={perplexity}
                    onChange={v => setPerplexity(v || 30)} style={{ width: 60 }} />
                </>
              )}
              <Button type="primary" icon={<ThunderboltOutlined />}
                loading={building || buildingUmap}
                onClick={handleBuild}>
                {building ? 'Embedding...' : buildingUmap ? `Running ${projectionMethod === 'tsne' ? 't-SNE' : 'PCA'}...` : 'Build Semantic Map'}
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
            then projects them into 3D via {projectionMethod === 'tsne' ? 't-SNE' : 'PCA'} for visual exploration.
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

      {/* Cluster controls (when data loaded) */}
      {data && (
        <Row gutter={[16, 8]} style={{ marginBottom: 12 }} align="middle">
          <Col>
            <Space>
              <ClusterOutlined />
              <Text strong style={{ fontSize: 12 }}>Clustering:</Text>
              <Radio.Group value={clusterMethod} onChange={e => setClusterMethod(e.target.value)} size="small">
                <Radio.Button value="dbscan">DBSCAN</Radio.Button>
                <Radio.Button value="kmeans">K-Means</Radio.Button>
              </Radio.Group>
              {clusterMethod === 'kmeans' && (
                <>
                  <Text type="secondary" style={{ fontSize: 11 }}>k:</Text>
                  <InputNumber size="small" min={2} max={30} value={clusterK}
                    onChange={v => setClusterK(v || 8)} style={{ width: 55 }} />
                </>
              )}
              <Button size="small" type="primary" loading={clusterLoading}
                onClick={fetchClusters}>
                Run Clustering
              </Button>
              {clusterMode && (
                <Button size="small" onClick={() => { setClusterMode(false); setClusterResult(null); setPointLabels(null) }}>
                  Clear Clusters
                </Button>
              )}
            </Space>
          </Col>
          {clusterResult && (
            <Col>
              <Space>
                <Tag color="blue">{clusterResult.n_clusters} clusters</Tag>
                {clusterResult.n_noise > 0 && <Tag color="default">{clusterResult.n_noise} noise</Tag>}
                {clusterResult.method === 'dbscan' && clusterResult.eps && (
                  <Tag>eps={clusterResult.eps}</Tag>
                )}
              </Space>
            </Col>
          )}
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
              {clusterMode ? (
                <>Color: points are colored by cluster. Click any point to see details.</>
              ) : (
                <>Color: <span style={{ color: '#ff4d4f' }}>■</span> negative → <span style={{ color: '#ccc' }}>■</span> neutral → <span style={{ color: '#52c41a' }}>■</span> positive.</>
              )}
              {' '}Drag to rotate, scroll to zoom.
            </Text>
          </div>
        </Card>
      ) : data && filteredPoints.length === 0 ? (
        <Card size="small">
          <Empty description="No points match the current filters" />
        </Card>
      ) : null}

      {/* Cluster summary panel */}
      {clusterResult && clusterResult.clusters.length > 0 && (
        <Card size="small" title={`Cluster Summary (${clusterResult.n_clusters} clusters)`}
          style={{ marginTop: 12 }}
          extra={<Text type="secondary" style={{ fontSize: 11 }}>Click a row to see details</Text>}>
          <Table
            size="small"
            dataSource={clusterResult.clusters.filter(c => c.id !== -1)}
            rowKey="id"
            pagination={false}
            onRow={(record) => ({
              onClick: () => { setSelectedCluster(record); setClusterDrawerOpen(true) },
              style: { cursor: 'pointer' },
            })}
            columns={[
              {
                title: 'Cluster', dataIndex: 'label', width: 100,
                render: (text, record) => (
                  <Space>
                    <Badge color={CLUSTER_COLORS[record.id % CLUSTER_COLORS.length]} />
                    <Text strong style={{ fontSize: 12 }}>{text}</Text>
                  </Space>
                ),
              },
              { title: 'Size', dataIndex: 'size', width: 70, sorter: (a, b) => a.size - b.size, defaultSortOrder: 'descend',
                render: v => v.toLocaleString() },
              {
                title: 'Avg Score', dataIndex: 'avg_score', width: 100, sorter: (a, b) => a.avg_score - b.avg_score,
                render: v => (
                  <Text style={{ color: v >= 0 ? '#52c41a' : '#ff4d4f', fontWeight: 600 }}>{v.toFixed(3)}</Text>
                ),
              },
              {
                title: 'Sentiment', width: 170,
                render: (_, record) => {
                  const dist = record.sentiment_distribution || {}
                  const total = Object.values(dist).reduce((a, b) => a + b, 0) || 1
                  const pos = ((dist.positive || 0) / total * 100).toFixed(0)
                  const neg = ((dist.negative || 0) / total * 100).toFixed(0)
                  return (
                    <Tooltip title={Object.entries(dist).map(([k, v]) => `${k}: ${v}`).join(', ')}>
                      <Progress
                        percent={100}
                        success={{ percent: Number(pos) }}
                        strokeColor="#ff4d4f"
                        trailColor="#d9d9d9"
                        size="small"
                        format={() => <Text style={{ fontSize: 10 }}>{pos}% pos / {neg}% neg</Text>}
                      />
                    </Tooltip>
                  )
                },
              },
              {
                title: 'Top Entities', width: 250,
                render: (_, record) => (
                  <span>
                    {(record.top_entities || []).slice(0, 4).map(e => (
                      <Tag key={e.name} style={{ fontSize: 10 }}>{e.name} ({e.count})</Tag>
                    ))}
                  </span>
                ),
              },
              {
                title: 'Top Topics', ellipsis: true,
                render: (_, record) => (
                  <span>
                    {(record.top_topics || []).slice(0, 4).map(t => (
                      <Tag key={t.name} color="blue" style={{ fontSize: 10 }}>{t.name} ({t.count})</Tag>
                    ))}
                  </span>
                ),
              },
            ]}
          />
          {clusterResult.n_noise > 0 && (
            <div style={{ marginTop: 8, cursor: 'pointer' }}
              onClick={() => {
                const noise = clusterResult.clusters.find(c => c.id === -1)
                if (noise) { setSelectedCluster(noise); setClusterDrawerOpen(true) }
              }}>
              <Badge color={NOISE_COLOR} />
              <Text type="secondary" style={{ fontSize: 11, marginLeft: 4 }}>
                Noise: {clusterResult.n_noise} unclustered points (click for details)
              </Text>
            </div>
          )}
        </Card>
      )}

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
            <Radio.Group value={projectionMethod} onChange={e => setProjectionMethod(e.target.value)} size="small">
              <Radio.Button value="pca">PCA</Radio.Button>
              <Radio.Button value="tsne">t-SNE</Radio.Button>
            </Radio.Group>
            {projectionMethod === 'tsne' && (
              <>
                <Text type="secondary" style={{ fontSize: 11 }}>Perplexity:</Text>
                <InputNumber size="small" min={5} max={100} value={perplexity}
                  onChange={v => setPerplexity(v || 30)} style={{ width: 60 }} />
              </>
            )}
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

      {/* Cluster detail drawer */}
      <Drawer open={clusterDrawerOpen} onClose={() => setClusterDrawerOpen(false)} width={560}
        title={selectedCluster ? selectedCluster.label : 'Cluster Detail'}>
        {selectedCluster && (
          <Space direction="vertical" size={16} style={{ width: '100%' }}>
            <Row gutter={16}>
              <Col span={8}>
                <Card size="small">
                  <Text type="secondary" style={{ fontSize: 11 }}>Size</Text>
                  <div style={{ fontSize: 22, fontWeight: 700 }}>{selectedCluster.size.toLocaleString()}</div>
                </Card>
              </Col>
              <Col span={8}>
                <Card size="small">
                  <Text type="secondary" style={{ fontSize: 11 }}>Avg Score</Text>
                  <div style={{ fontSize: 22, fontWeight: 700, color: selectedCluster.avg_score >= 0 ? '#52c41a' : '#ff4d4f' }}>
                    {selectedCluster.avg_score.toFixed(3)}
                  </div>
                </Card>
              </Col>
              <Col span={8}>
                <Card size="small">
                  <Text type="secondary" style={{ fontSize: 11 }}>Sentiment</Text>
                  <div style={{ marginTop: 4 }}>
                    {Object.entries(selectedCluster.sentiment_distribution || {}).map(([k, v]) => (
                      <Tag key={k} color={k === 'positive' ? 'green' : k === 'negative' ? 'red' : 'default'}
                        style={{ fontSize: 10 }}>{k}: {v}</Tag>
                    ))}
                  </div>
                </Card>
              </Col>
            </Row>

            <div>
              <Text strong>Top Entities</Text>
              <div style={{ marginTop: 6 }}>
                {(selectedCluster.top_entities || []).map(e => (
                  <Tag key={e.name} style={{ marginBottom: 4 }}>{e.name} ({e.count})</Tag>
                ))}
              </div>
            </div>

            <div>
              <Text strong>Top Topics</Text>
              <div style={{ marginTop: 6 }}>
                {(selectedCluster.top_topics || []).map(t => (
                  <Tag key={t.name} color="blue" style={{ marginBottom: 4 }}>{t.name} ({t.count})</Tag>
                ))}
              </div>
            </div>

            <Divider style={{ margin: '8px 0' }} />
            <div>
              <Text strong>Sample Contexts</Text>
              {(selectedCluster.sample_contexts || []).map((ctx, i) => (
                <Card key={i} size="small" style={{ marginTop: 8 }}>
                  <Paragraph style={{ fontSize: 12, marginBottom: 0, whiteSpace: 'pre-wrap' }}>{ctx}</Paragraph>
                </Card>
              ))}
            </div>
          </Space>
        )}
      </Drawer>
    </Spin>
  )
}
