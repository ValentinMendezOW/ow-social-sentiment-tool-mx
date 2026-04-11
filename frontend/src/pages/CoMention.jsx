import { useEffect, useState, useCallback, useMemo } from 'react'
import { Row, Col, Card, Spin, Table, Tag, Button, Select, Radio, Empty, Space, Statistic, Drawer, Typography, Divider } from 'antd'
import { DownloadOutlined, ArrowRightOutlined, HeatMapOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import { downloadCSV } from '../utils/csvExport'
import { filtersToParams } from '../utils/filterParams'

const { Text, Paragraph } = Typography

// Color scale for heatmap: white (0) → light red → deep red
function heatColor(val, max) {
  if (!val || !max) return '#fff'
  const t = Math.min(val / max, 1)
  if (t < 0.15) return '#fff5f5'
  if (t < 0.3) return '#fde8e8'
  if (t < 0.5) return '#f5b7b7'
  if (t < 0.7) return '#e88080'
  return '#d43d3d'
}

function heatLabel(val, max) {
  if (!val) return 'L'
  const t = val / max
  if (t < 0.25) return 'L'
  if (t < 0.6) return 'M'
  return 'H'
}

export default function CoMention() {
  const { filters, selectedTopics, projectId, runId, runs, project } = useOutletContext()
  const [loading, setLoading] = useState(false)

  // Heatmap state
  const [level, setLevel] = useState('post')
  const [matrixData, setMatrixData] = useState(null)

  // Detail drawer
  const [detailOpen, setDetailOpen] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailData, setDetailData] = useState(null)
  const [detailPair, setDetailPair] = useState(null)

  // Posts drawer (for drilling into individual threads)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})
  const openDrawer = useCallback((title, fp) => {
    setDrawerTitle(title); setDrawerFilters(fp); setDrawerOpen(true)
  }, [])

  // Run detection
  const selectedRun = runs?.find(r => r.id === runId)
  const hasPipeline = selectedRun?.steps?.includes('pipeline') || false

  // Fetch matrix
  useEffect(() => {
    if (!runId || !hasPipeline) { setMatrixData(null); return }
    setLoading(true)
    api.get('/analysis/pipeline-comention-matrix', { params: { run_id: runId, level } })
      .then(r => setMatrixData(r.data))
      .catch(() => setMatrixData(null))
      .finally(() => setLoading(false))
  }, [runId, level, hasPipeline])

  const entities = matrixData?.entities || []
  const matrix = matrixData?.matrix || []
  const maxOffDiag = useMemo(() => {
    let mx = 1
    for (let i = 0; i < matrix.length; i++)
      for (let j = 0; j < matrix.length; j++)
        if (i !== j && matrix[i][j] > mx) mx = matrix[i][j]
    return mx
  }, [matrix])

  // Handle cell click
  const handleCellClick = useCallback((entityA, entityB) => {
    if (entityA === entityB) return
    setDetailPair({ a: entityA, b: entityB })
    setDetailOpen(true)
    setDetailLoading(true)
    setDetailData(null)
    api.get('/analysis/pipeline-comention-detail', {
      params: { run_id: runId, entity_a: entityA, entity_b: entityB, level }
    }).then(r => setDetailData(r.data))
      .catch(() => setDetailData(null))
      .finally(() => setDetailLoading(false))
  }, [runId, level])

  // Target entity highlight
  const targetCompany = project?.target_company || ''

  if (!hasPipeline) {
    return (
      <Card>
        <Empty description="Co-mention heatmap requires a pipeline analysis run with Entity Sentiment enabled. Select a pipeline run from the header." />
      </Card>
    )
  }

  return (
    <Spin spinning={loading}>
      {/* Header */}
      <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: 600, fontSize: 16 }}>
          <HeatMapOutlined style={{ marginRight: 8 }} />
          Entity Co-Mention Analysis
        </span>
        <Space>
          <Text type="secondary" style={{ fontSize: 11 }}>Co-mention level:</Text>
          <Radio.Group size="small" value={level} onChange={e => setLevel(e.target.value)}
            buttonStyle="solid">
            <Radio.Button value="thread">Thread</Radio.Button>
            <Radio.Button value="post">Post</Radio.Button>
            <Radio.Button value="comment">Comment</Radio.Button>
          </Radio.Group>
        </Space>
      </div>

      {entities.length > 0 ? (
        <Row gutter={16}>
          {/* Heatmap Table */}
          <Col flex="1">
            <Card size="small" title="Co-Mentioned Entities"
              extra={
                <Space>
                  <Tag>{entities.length} entities</Tag>
                  <Tag>H = High &nbsp; M = Medium &nbsp; L = Low</Tag>
                  <Button icon={<DownloadOutlined />} size="small" onClick={() => {
                    const headers = ['Entity', ...entities]
                    const rows = entities.map((e, i) => [e, ...matrix[i]])
                    downloadCSV('comention_matrix.csv', headers, rows)
                  }} />
                </Space>
              }>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
                  <thead>
                    <tr>
                      <th style={{ padding: '6px 10px', textAlign: 'left', borderBottom: '2px solid #d4a843', minWidth: 120 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <span>Main Discussion Banks ↓</span>
                        </div>
                      </th>
                      {entities.map(e => (
                        <th key={e} style={{
                          padding: '6px 8px', textAlign: 'center', borderBottom: '2px solid #d4a843',
                          minWidth: 60, maxWidth: 90, fontSize: 11, fontWeight: 600,
                          writingMode: entities.length > 8 ? 'vertical-lr' : 'horizontal-tb',
                          color: e === targetCompany ? '#d43d3d' : '#333',
                        }}>
                          {e}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {entities.map((rowEntity, i) => (
                      <tr key={rowEntity}>
                        <td style={{
                          padding: '6px 10px', fontWeight: 600, borderBottom: '1px solid #f0f0f0',
                          color: rowEntity === targetCompany ? '#d43d3d' : '#333',
                          whiteSpace: 'nowrap',
                        }}>
                          {rowEntity}
                        </td>
                        {entities.map((colEntity, j) => {
                          const val = matrix[i]?.[j] || 0
                          const isDiag = i === j
                          return (
                            <td key={colEntity} style={{
                              padding: '4px 6px', textAlign: 'center',
                              borderBottom: '1px solid #f0f0f0',
                              background: isDiag ? '#f5f5f5' : heatColor(val, maxOffDiag),
                              cursor: isDiag ? 'default' : 'pointer',
                              fontWeight: 600, fontSize: 12,
                              color: isDiag ? '#999' : (val / maxOffDiag > 0.5 ? '#fff' : '#333'),
                              transition: 'box-shadow 0.15s',
                            }}
                            onClick={() => !isDiag && val > 0 && handleCellClick(rowEntity, colEntity)}
                            onMouseEnter={e => { if (!isDiag && val > 0) e.currentTarget.style.boxShadow = 'inset 0 0 0 2px #d4a843' }}
                            onMouseLeave={e => { e.currentTarget.style.boxShadow = 'none' }}
                            title={isDiag
                              ? `${rowEntity}: mentioned in ${val} ${level}s`
                              : `${rowEntity} + ${colEntity}: co-mentioned in ${val} ${level}s`}>
                              {isDiag ? val : (val > 0 ? heatLabel(val, maxOffDiag) : '')}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </Col>
        </Row>
      ) : (
        <Card>
          <Empty description="No entity sentiment data — ensure Entity Sentiment is enabled in the pipeline configuration" />
        </Card>
      )}

      {/* Detail Drawer */}
      <Drawer
        title={detailPair ? `${detailPair.a} × ${detailPair.b}` : 'Co-Mention Detail'}
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        width={560}
        destroyOnClose
      >
        <Spin spinning={detailLoading}>
          {detailData ? (
            <div>
              {/* Header stats */}
              <Row gutter={16} style={{ marginBottom: 16 }}>
                <Col span={8}>
                  <Statistic title={`Co-mentioned ${level}s`} value={detailData.co_mention_count} />
                </Col>
                {detailData.sentiment && Object.entries(detailData.sentiment).map(([entity, data]) => (
                  <Col span={8} key={entity}>
                    <Statistic
                      title={entity}
                      value={data.avg_score}
                      precision={2}
                      valueStyle={{ color: data.avg_score >= 0.1 ? '#52c41a' : data.avg_score <= -0.1 ? '#ff4d4f' : '#666' }}
                      suffix={<Text type="secondary" style={{ fontSize: 11 }}>({data.count})</Text>}
                    />
                  </Col>
                ))}
              </Row>

              {/* Top topics */}
              {detailData.top_topics?.length > 0 && (
                <>
                  <Divider style={{ margin: '12px 0' }} />
                  <Text strong style={{ marginBottom: 8, display: 'block' }}>Top Topics Discussed Together</Text>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 16 }}>
                    {detailData.top_topics.map(t => (
                      <Tag key={t.topic} color="blue">{t.topic} ({t.count})</Tag>
                    ))}
                  </div>
                </>
              )}

              {/* Thread list */}
              <Divider style={{ margin: '12px 0' }} />
              <Text strong style={{ marginBottom: 8, display: 'block' }}>
                {level === 'comment' ? 'Comments' : 'Threads'} ({detailData.threads?.length || 0})
              </Text>
              <div style={{ maxHeight: 400, overflow: 'auto' }}>
                {(detailData.threads || []).map((t, i) => (
                  <div key={i} style={{
                    padding: '6px 8px', marginBottom: 4, background: '#fafafa',
                    borderRadius: 4, cursor: 'pointer', fontSize: 12,
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                  }}
                  onClick={() => openDrawer(
                    `${detailPair.a} + ${detailPair.b}`,
                    { source_url: t.source_url }
                  )}>
                    <Text style={{ fontSize: 11 }} ellipsis={{ tooltip: t.source_url }}>
                      {t.source_url?.replace(/https?:\/\/(old\.)?reddit\.com\/r\//, 'r/')?.slice(0, 80)}
                    </Text>
                    {t.comment_id && <Tag style={{ fontSize: 10 }}>{t.comment_id}</Tag>}
                    <ArrowRightOutlined style={{ color: '#999', fontSize: 10 }} />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <Empty description="Click a cell in the heatmap to see details" />
          )}
        </Spin>
      </Drawer>

      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
