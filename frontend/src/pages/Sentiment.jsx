import { useEffect, useState, useMemo } from 'react'
import { Row, Col, Card, Statistic, Spin, Select, Table, Tag, Radio, Tooltip, Drawer, List, Space, Collapse, Modal, Input, Button, Empty, Segmented } from 'antd'
import { DownloadOutlined, UnorderedListOutlined, LinkOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import ExportHtmlButton from '../components/ExportHtmlButton'

const COLORS = { positive: '#52c41a', negative: '#ff4d4f', neutral: '#8c8c8c', mixed: '#faad14' }
const ENTITY_COLORS = ['#d4a843', '#5470c6', '#91cc75', '#ee6666', '#73c0de', '#fc8452']

export default function Sentiment() {
  const { projectId, runId, runs, project } = useOutletContext()

  // Entity selectors
  const entityOptions = useMemo(() => {
    if (!project) return []
    const opts = []
    if (project.target_company) opts.push(project.target_company)
    if (project.competitors) {
      const comps = typeof project.competitors === 'string'
        ? project.competitors.split(',').map(s => s.trim()).filter(Boolean)
        : Array.isArray(project.competitors) ? project.competitors : []
      comps.forEach(c => { if (!opts.includes(c)) opts.push(c) })
    }
    return opts
  }, [project])

  const [primaryEntity, setPrimaryEntity] = useState(null)
  const [compareEntities, setCompareEntities] = useState([])
  const [sourceLevel, setSourceLevel] = useState('post')

  // Data
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [summary, setSummary] = useState(null)
  const [topicLoading, setTopicLoading] = useState(false)
  const [topicData, setTopicData] = useState([])

  // Context detail drawer
  const [ctxDrawerOpen, setCtxDrawerOpen] = useState(false)
  const [ctxDrawerTitle, setCtxDrawerTitle] = useState('')
  const [ctxDrawerItems, setCtxDrawerItems] = useState([])

  // Sentiment posts modal (clickable donut)
  const [postsModalOpen, setPostsModalOpen] = useState(false)
  const [postsModalTitle, setPostsModalTitle] = useState('')
  const [postsModalData, setPostsModalData] = useState([])
  const [postsModalSearch, setPostsModalSearch] = useState('')

  // Sentiment clusters
  const [clusters, setClusters] = useState(null)
  const [clustersTags, setClustersTags] = useState(null)
  const [clustersDiscovery, setClustersDiscovery] = useState(null)
  const [clusterMethod, setClusterMethod] = useState('polarity')
  // Cluster threads drawer state
  const [clusterDrawerOpen, setClusterDrawerOpen] = useState(false)
  const [clusterDrawerTitle, setClusterDrawerTitle] = useState('')
  const [clusterDrawerThreads, setClusterDrawerThreads] = useState([])
  const [clusterDrawerLoading, setClusterDrawerLoading] = useState(false)
  const [clusterDrawerSearch, setClusterDrawerSearch] = useState('')
  const [expandedThread, setExpandedThread] = useState(null)
  // Consolidated tags?
  const currentRun = runs?.find(r => r.id === runId)
  const useConsolidated = currentRun?.has_consolidated_tags === 1

  // Set default primary entity from project
  useEffect(() => {
    if (!primaryEntity && entityOptions.length > 0) {
      setPrimaryEntity(entityOptions[0])
    }
  }, [entityOptions])

  // Fetch primary entity summary
  useEffect(() => {
    if (!runId || !primaryEntity) return
    setSummaryLoading(true)
    api.get('/analysis/pipeline-entity-sentiment-summary', {
      params: { run_id: runId, entity: primaryEntity, source_level: sourceLevel },
    })
      .then(r => { setSummary(r.data); setSummaryLoading(false) })
      .catch(() => { setSummary(null); setSummaryLoading(false) })
  }, [runId, primaryEntity, sourceLevel])

  // Fetch sentiment by topic
  useEffect(() => {
    if (!runId || !primaryEntity) return
    setTopicLoading(true)
    const allEntities = [primaryEntity, ...compareEntities].join(',')
    api.get('/analysis/pipeline-sentiment-by-topic', {
      params: { run_id: runId, entities: allEntities, source_level: sourceLevel, use_consolidated: useConsolidated },
    })
      .then(r => { setTopicData(Array.isArray(r.data) ? r.data : []); setTopicLoading(false) })
      .catch(() => { setTopicData([]); setTopicLoading(false) })
  }, [runId, primaryEntity, compareEntities, sourceLevel, useConsolidated])

  // Fetch sentiment clusters (if they exist)
  useEffect(() => {
    if (!runId) { setClusters(null); return }
    api.get('/jobs/meta-analysis/sentiment-clusters', { params: { run_id: runId } })
      .then(r => setClusters(r.data?.entities || null))
      .catch(() => setClusters(null))
  }, [runId])

  // Fetch tag-based clusters
  useEffect(() => {
    if (!runId) { setClustersTags(null); return }
    api.get('/jobs/meta-analysis/sentiment-clusters-tags', { params: { run_id: runId, source_level: sourceLevel } })
      .then(r => setClustersTags(r.data?.entities || null))
      .catch(() => setClustersTags(null))
  }, [runId, sourceLevel])

  // Fetch discovery clusters
  useEffect(() => {
    if (!runId) { setClustersDiscovery(null); return }
    api.get('/jobs/meta-analysis/sentiment-clusters-discovery', { params: { run_id: runId, source_level: sourceLevel } })
      .then(r => setClustersDiscovery(r.data?.entities || null))
      .catch(() => setClustersDiscovery(null))
  }, [runId, sourceLevel])

  // Get clusters for current primary entity and source level (polarity method)
  const entityClusters = useMemo(() => {
    if (!clusters || !primaryEntity) return null
    const ec = clusters[primaryEntity]
    if (!ec) return null
    const level = sourceLevel === 'all' ? 'post' : sourceLevel
    const low = ec[`${level}_low`]
    const high = ec[`${level}_high`]
    if ((!low || !low.groups?.length) && (!high || !high.groups?.length)) return null
    return { low, high }
  }, [clusters, primaryEntity, sourceLevel])

  // Get tag-based clusters for current primary entity
  const entityClustersTags = useMemo(() => {
    if (!clustersTags || !primaryEntity) return null
    const ec = clustersTags[primaryEntity]
    if (!ec || !ec.groups?.length) return null
    return ec
  }, [clustersTags, primaryEntity])

  // Get discovery clusters for current primary entity
  const entityClustersDiscovery = useMemo(() => {
    if (!clustersDiscovery || !primaryEntity) return null
    const ec = clustersDiscovery[primaryEntity]
    if (!ec || !ec.groups?.length || ec.skipped) return null
    return ec
  }, [clustersDiscovery, primaryEntity])

  // Determine which cluster methods have data
  const availableClusterMethods = useMemo(() => {
    const methods = []
    if (entityClusters) methods.push({ label: 'Polarity', value: 'polarity' })
    if (entityClustersTags) methods.push({ label: 'Tag-Based', value: 'tags' })
    if (entityClustersDiscovery) methods.push({ label: 'Discovery', value: 'discovery' })
    return methods
  }, [entityClusters, entityClustersTags, entityClustersDiscovery])

  // Donut chart for primary entity distribution
  const pieOption = useMemo(() => {
    if (!summary?.distribution?.length) return {}
    return {
      tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' },
      legend: { bottom: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11 } },
      series: [{
        type: 'pie', radius: ['35%', '55%'], center: ['50%', '45%'],
        data: summary.distribution.map(d => ({
          value: d.count, name: d.label,
          itemStyle: { color: COLORS[d.label] || '#d4a843' },
        })),
        label: { show: true, formatter: '{b}\n{d}%', fontSize: 11 },
      }],
    }
  }, [summary])

  // Sentiment by topic bar chart — primary + comparison entities
  const topicBarOption = useMemo(() => {
    if (!topicData.length) return {}
    const allEntities = [primaryEntity, ...compareEntities]
    const topics = topicData.filter(t => t.topic !== '_untagged').slice(0, 25).map(t => t.topic)
    return {
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { data: allEntities, bottom: 0 },
      grid: { left: 150, right: 60, bottom: 40, top: 10 },
      xAxis: { type: 'value', name: 'Avg Score', min: -1, max: 1,
        axisLine: { onZero: true },
      },
      yAxis: { type: 'category', data: [...topics].reverse(), axisLabel: { width: 140, overflow: 'truncate' } },
      series: allEntities.map((ent, idx) => ({
        name: ent,
        type: 'bar',
        data: [...topics].reverse().map(topic => {
          const row = topicData.find(t => t.topic === topic)
          return row?.entities?.[ent]?.avg_score ?? 0
        }),
        color: ENTITY_COLORS[idx % ENTITY_COLORS.length],
        barMaxWidth: 18,
        label: idx === 0 ? { show: true, position: 'right', fontSize: 10, formatter: p => p.value?.toFixed(2) } : undefined,
      })),
    }
  }, [topicData, primaryEntity, compareEntities])

  // Comparison entity options (exclude primary)
  const compareOptions = useMemo(() =>
    entityOptions.filter(e => e !== primaryEntity).map(e => ({ label: e, value: e })),
    [entityOptions, primaryEntity]
  )

  // Topic table columns
  const topicColumns = useMemo(() => {
    const allEntities = [primaryEntity, ...compareEntities]
    const cols = [
      { title: 'Topic', dataIndex: 'topic', width: 200, fixed: 'left',
        render: t => t === '_untagged' ? <span style={{ color: '#999' }}>Untagged</span> : t },
      { title: `${primaryEntity || 'Primary'} Mentions`, dataIndex: 'primary_count', width: 110, align: 'right',
        sorter: (a, b) => a.primary_count - b.primary_count, defaultSortOrder: 'descend' },
      { title: `${primaryEntity || 'Primary'} Avg`, dataIndex: 'primary_avg_score', width: 100, align: 'right',
        sorter: (a, b) => a.primary_avg_score - b.primary_avg_score,
        render: v => <span style={{ color: v >= 0 ? '#52c41a' : '#ff4d4f', fontWeight: 600 }}>
          {v >= 0 ? '+' : ''}{v?.toFixed(3)}</span> },
      { title: 'Breakdown', key: 'breakdown', width: 240,
        render: (_, r) => {
          const dist = r.primary_distribution || {}
          const total = r.primary_count || 1
          const segments = ['positive', 'neutral', 'negative', 'mixed']
            .map(s => ({ label: s, count: dist[s] || 0, pct: Math.round((dist[s] || 0) / total * 100) }))
            .filter(s => s.pct > 0)
          return (
            <div style={{ display: 'flex', height: 20, borderRadius: 3, overflow: 'hidden' }}>
              {segments.map(s => (
                <Tooltip key={s.label} title={`${s.label}: ${s.count} (${s.pct}%)`}>
                  <div style={{ width: `${s.pct}%`, background: COLORS[s.label], minWidth: s.pct > 2 ? 14 : 0,
                    textAlign: 'center', color: '#fff', fontSize: 10, lineHeight: '20px' }}>
                    {s.pct > 10 ? `${s.pct}%` : ''}</div>
                </Tooltip>
              ))}
            </div>
          )
        },
      },
    ]
    // Add comparison entity columns
    compareEntities.forEach(ent => {
      cols.push(
        { title: `${ent} Mentions`, key: `${ent}_count`, width: 110, align: 'right',
          sorter: (a, b) => (a.entities?.[ent]?.count || 0) - (b.entities?.[ent]?.count || 0),
          render: (_, r) => r.entities?.[ent]?.count || 0 },
        { title: `${ent} Avg`, key: `${ent}_avg`, width: 100, align: 'right',
          sorter: (a, b) => (a.entities?.[ent]?.avg_score || 0) - (b.entities?.[ent]?.avg_score || 0),
          render: (_, r) => {
            const v = r.entities?.[ent]?.avg_score
            if (v == null) return '—'
            return <span style={{ color: v >= 0 ? '#52c41a' : '#ff4d4f' }}>
              {v >= 0 ? '+' : ''}{v.toFixed(3)}</span>
          } },
      )
    })
    return cols
  }, [primaryEntity, compareEntities])

  const openContextDrawer = (title, items) => {
    setCtxDrawerTitle(title)
    setCtxDrawerItems(items || [])
    setCtxDrawerOpen(true)
  }

  // Open modal for a sentiment slice from the donut chart
  const openPostsModal = (sentimentLabel) => {
    const items = summary?.all_items?.filter(i => i.sentiment === sentimentLabel) || []
    setPostsModalTitle(`${primaryEntity} — ${sentimentLabel} (${items.length})`)
    setPostsModalData(items)
    setPostsModalSearch('')
    setPostsModalOpen(true)
  }

  // Open cluster threads drawer — fetch thread content for each URL
  const openClusterPosts = (groupName, sourceUrls) => {
    if (!sourceUrls?.length) return
    setClusterDrawerTitle(`${primaryEntity} — ${groupName}`)
    setClusterDrawerThreads([])
    setClusterDrawerSearch('')
    setExpandedThread(null)
    setClusterDrawerOpen(true)
    setClusterDrawerLoading(true)

    // Fetch thread content for each URL in parallel
    Promise.allSettled(
      sourceUrls.map(url =>
        api.get('/analysis/thread-content', { params: { source_url: url, project_id: projectId } })
          .then(r => ({ ...r.data, source_url: url }))
          .catch(() => ({ found: false, source_url: url, title: '', body: '', comments: [] }))
      )
    ).then(results => {
      const threads = results
        .map(r => r.status === 'fulfilled' ? r.value : { found: false, source_url: '', title: '(failed)', body: '', comments: [] })
        .filter(t => t.found || t.source_url)
      setClusterDrawerThreads(threads)
      setClusterDrawerLoading(false)
    })
  }

  // Export clusters as HTML
  const exportClustersHtml = (polarity) => {
    const level = sourceLevel === 'all' ? 'post' : sourceLevel
    const params = new URLSearchParams({
      run_id: runId, entity: primaryEntity, polarity, source_level: level, project_id: projectId,
    })
    window.open(`${api.defaults.baseURL}/analysis/export-clusters-html?${params}`, '_blank')
  }

  const filteredModalData = useMemo(() => {
    if (!postsModalSearch) return postsModalData
    const q = postsModalSearch.toLowerCase()
    return postsModalData.filter(i => (i.context || '').toLowerCase().includes(q))
  }, [postsModalData, postsModalSearch])

  const modalColumns = [
    { title: 'Score', dataIndex: 'score', width: 80, align: 'right',
      sorter: (a, b) => (a.score || 0) - (b.score || 0), defaultSortOrder: 'ascend',
      render: v => <span style={{ color: v >= 0 ? '#52c41a' : '#ff4d4f', fontWeight: 600 }}>{v?.toFixed(2)}</span> },
    { title: 'Sentiment', dataIndex: 'sentiment', width: 90,
      render: v => <Tag color={COLORS[v]}>{v}</Tag> },
    { title: 'Context', dataIndex: 'context',
      render: v => <span style={{ fontSize: 12 }}>{v}</span> },
    { title: '', dataIndex: 'source_url', width: 60, align: 'center',
      render: v => v ? <a href={v} target="_blank" rel="noreferrer" style={{ fontSize: 11 }}>Source</a> : null },
  ]

  return (
    <Spin spinning={summaryLoading && topicLoading}>
      {/* Header controls */}
      <Row gutter={16} align="middle" style={{ marginBottom: 16 }}>
        <Col>
          <span style={{ fontWeight: 600, fontSize: 16, marginRight: 12 }}>Sentiment &amp; Rating</span>
        </Col>
        <Col>
          <Space>
            <span style={{ fontSize: 12, color: '#888' }}>Primary Entity:</span>
            <Select value={primaryEntity} onChange={v => { setPrimaryEntity(v); setCompareEntities(prev => prev.filter(e => e !== v)) }}
              style={{ width: 180 }} options={entityOptions.map(e => ({ label: e, value: e }))} />
          </Space>
        </Col>
        <Col>
          <Space>
            <span style={{ fontSize: 12, color: '#888' }}>Compare:</span>
            <Select mode="multiple" value={compareEntities}
              onChange={v => setCompareEntities(v.slice(0, 2))}
              maxCount={2} style={{ minWidth: 220 }}
              options={compareOptions} placeholder="Up to 2 entities" allowClear />
          </Space>
        </Col>
        <Col>
          <Radio.Group value={sourceLevel} onChange={e => setSourceLevel(e.target.value)} size="small">
            <Radio.Button value="post">Post</Radio.Button>
            <Radio.Button value="comment">Comment</Radio.Button>
            <Radio.Button value="all">All</Radio.Button>
          </Radio.Group>
        </Col>
        <Col flex="auto" style={{ textAlign: 'right' }}>
          <ExportHtmlButton page="sentiment" params={{ run_id: runId, project_id: projectId, entity: primaryEntity, source_level: sourceLevel }} />
        </Col>
      </Row>

      {/* Summary cards */}
      {summary && (
        <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
          <Col span={4}>
            <Card size="small"><Statistic title="Total Items" value={summary.total_items} /></Card>
          </Col>
          <Col span={4}>
            <Card size="small">
              <Statistic title="Avg Score" value={summary.avg_score} precision={3}
                valueStyle={{ color: summary.avg_score >= 0 ? '#52c41a' : '#ff4d4f' }}
                prefix={summary.avg_score >= 0 ? '▲' : '▼'} />
            </Card>
          </Col>
          {['positive', 'negative', 'neutral', 'mixed'].map(label => {
            const d = summary.distribution?.find(d => d.label === label)
            if (!d) return null
            return (
              <Col span={4} key={label}>
                <Card size="small">
                  <Statistic title={label.charAt(0).toUpperCase() + label.slice(1)} value={d.count}
                    valueStyle={{ color: COLORS[label] }} />
                </Card>
              </Col>
            )
          })}
        </Row>
      )}

      {/* Distribution donut + Top negative + Top positive */}
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col span={6}>
          <Card title={`${primaryEntity || ''} Distribution`} size="small" loading={summaryLoading}>
            {summary?.distribution?.length > 0
              ? <ReactECharts option={pieOption} style={{ height: 280 }}
                  onEvents={{ click: p => openPostsModal(p.name) }} />
              : <div style={{ height: 280, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ccc' }}>No data</div>}
          </Card>
        </Col>
        <Col span={9}>
          <Card title={<span><span style={{ color: '#ff4d4f' }}>▼</span> Top Negative Contexts</span>} size="small" loading={summaryLoading}
            extra={summary?.top_negative?.length > 5 &&
              <a onClick={() => openContextDrawer(`${primaryEntity} — Negative`, summary.top_negative)}>View all</a>}>
            <List size="small" dataSource={(summary?.top_negative || []).slice(0, 5)}
              renderItem={item => (
                <List.Item style={{ padding: '4px 0' }}>
                  <div style={{ width: '100%' }}>
                    <span style={{ fontWeight: 600, color: '#ff4d4f', marginRight: 6, fontSize: 12 }}>{item.score?.toFixed(2)}</span>
                    <span style={{ color: '#555', fontSize: 12 }}>{item.context}</span>
                  </div>
                </List.Item>
              )} locale={{ emptyText: 'No negative items' }} />
          </Card>
        </Col>
        <Col span={9}>
          <Card title={<span><span style={{ color: '#52c41a' }}>▲</span> Top Positive Contexts</span>} size="small" loading={summaryLoading}
            extra={summary?.top_positive?.length > 5 &&
              <a onClick={() => openContextDrawer(`${primaryEntity} — Positive`, summary.top_positive)}>View all</a>}>
            <List size="small" dataSource={(summary?.top_positive || []).slice(0, 5)}
              renderItem={item => (
                <List.Item style={{ padding: '4px 0' }}>
                  <div style={{ width: '100%' }}>
                    <span style={{ fontWeight: 600, color: '#52c41a', marginRight: 6, fontSize: 12 }}>+{item.score?.toFixed(2)}</span>
                    <span style={{ color: '#555', fontSize: 12 }}>{item.context}</span>
                  </div>
                </List.Item>
              )} locale={{ emptyText: 'No positive items' }} />
          </Card>
        </Col>
      </Row>

      {/* Sentiment Clusters */}
      {availableClusterMethods.length > 0 && (
        <>
          {availableClusterMethods.length > 1 && (
            <div style={{ marginBottom: 12 }}>
              <span style={{ fontSize: 12, color: '#888', marginRight: 8 }}>Clustering Method:</span>
              <Segmented
                value={availableClusterMethods.some(m => m.value === clusterMethod) ? clusterMethod : availableClusterMethods[0]?.value}
                options={availableClusterMethods}
                onChange={setClusterMethod}
                size="small"
              />
            </div>
          )}

          {/* Polarity view */}
          {(clusterMethod === 'polarity' || availableClusterMethods.length === 1 && availableClusterMethods[0]?.value === 'polarity') && entityClusters && (
            <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
              {entityClusters.low?.groups?.length > 0 && (
                <Col span={12}>
                  <Card title={<span><span style={{ color: '#ff4d4f' }}>▼</span> Negative Sentiment Clusters ({entityClusters.low.item_count} items)</span>} size="small"
                    extra={<Button size="small" icon={<DownloadOutlined />} onClick={() => exportClustersHtml('low')}>Export HTML</Button>}>
                    <Collapse size="small" ghost items={entityClusters.low.groups.map((g, i) => ({
                      key: i,
                      label: <span><Tag color="red" style={{ fontSize: 10 }}>{g.count}</Tag> {g.name} <span style={{ color: '#999', fontSize: 11 }}>avg {g.avg_score?.toFixed(2)}</span></span>,
                      children: <div>
                        {g.summary && <div style={{ fontSize: 12, color: '#555', marginBottom: 8 }}>{g.summary}</div>}
                        {g.sample_contexts?.map((c, ci) => <div key={ci} style={{ fontSize: 11, color: '#666', marginBottom: 4, paddingLeft: 8, borderLeft: '2px solid #ff4d4f' }}>{c}</div>)}
                        {g.source_urls?.length > 0 && (
                          <Button size="small" icon={<UnorderedListOutlined />} style={{ marginTop: 8 }}
                            onClick={(e) => { e.stopPropagation(); openClusterPosts(g.name, g.source_urls) }}>
                            View {g.source_urls.length} Threads
                          </Button>
                        )}
                      </div>,
                    }))} />
                  </Card>
                </Col>
              )}
              {entityClusters.high?.groups?.length > 0 && (
                <Col span={12}>
                  <Card title={<span><span style={{ color: '#52c41a' }}>▲</span> Positive Sentiment Clusters ({entityClusters.high.item_count} items)</span>} size="small"
                    extra={<Button size="small" icon={<DownloadOutlined />} onClick={() => exportClustersHtml('high')}>Export HTML</Button>}>
                    <Collapse size="small" ghost items={entityClusters.high.groups.map((g, i) => ({
                      key: i,
                      label: <span><Tag color="green" style={{ fontSize: 10 }}>{g.count}</Tag> {g.name} <span style={{ color: '#999', fontSize: 11 }}>avg {g.avg_score?.toFixed(2)}</span></span>,
                      children: <div>
                        {g.summary && <div style={{ fontSize: 12, color: '#555', marginBottom: 8 }}>{g.summary}</div>}
                        {g.sample_contexts?.map((c, ci) => <div key={ci} style={{ fontSize: 11, color: '#666', marginBottom: 4, paddingLeft: 8, borderLeft: '2px solid #52c41a' }}>{c}</div>)}
                        {g.source_urls?.length > 0 && (
                          <Button size="small" icon={<UnorderedListOutlined />} style={{ marginTop: 8 }}
                            onClick={(e) => { e.stopPropagation(); openClusterPosts(g.name, g.source_urls) }}>
                            View {g.source_urls.length} Threads
                          </Button>
                        )}
                      </div>,
                    }))} />
                  </Card>
                </Col>
              )}
            </Row>
          )}

          {/* Tag-based view */}
          {clusterMethod === 'tags' && entityClustersTags && (
            <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
              <Col span={24}>
                <Card title={<span>Tag-Based Sentiment Clusters ({entityClustersTags.groups.length} groups)</span>} size="small">
                  <Collapse size="small" ghost items={entityClustersTags.groups.map((g, i) => ({
                    key: i,
                    label: (
                      <span>
                        <Tag color={g.avg_score >= 0 ? 'green' : 'red'} style={{ fontSize: 10 }}>{g.count}</Tag>
                        {g.name}
                        <span style={{ color: '#999', fontSize: 11, marginLeft: 8 }}>
                          avg {g.avg_score?.toFixed(2)} · range [{g.min_score?.toFixed(2)}, {g.max_score?.toFixed(2)}]
                        </span>
                        {g.post_count > 0 && <Tag style={{ fontSize: 10, marginLeft: 4 }}>{g.post_count} posts</Tag>}
                        {g.comment_count > 0 && <Tag style={{ fontSize: 10, marginLeft: 2 }}>{g.comment_count} comments</Tag>}
                      </span>
                    ),
                    children: <div>
                      {g.sample_contexts?.map((c, ci) => (
                        <div key={ci} style={{ fontSize: 11, color: '#666', marginBottom: 4, paddingLeft: 8, borderLeft: `2px solid ${g.avg_score >= 0 ? '#52c41a' : '#ff4d4f'}` }}>{c}</div>
                      ))}
                      {g.source_urls?.length > 0 && (
                        <Button size="small" icon={<UnorderedListOutlined />} style={{ marginTop: 8 }}
                          onClick={(e) => { e.stopPropagation(); openClusterPosts(g.name, g.source_urls) }}>
                          View {g.source_urls.length} Threads
                        </Button>
                      )}
                    </div>,
                  }))} />
                </Card>
              </Col>
            </Row>
          )}

          {/* Discovery view */}
          {clusterMethod === 'discovery' && entityClustersDiscovery && (
            <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
              <Col span={24}>
                <Card title={<span>Discovery Sentiment Clusters ({entityClustersDiscovery.groups.length} clusters from {entityClustersDiscovery.item_count} sampled items)</span>} size="small">
                  <Collapse size="small" ghost items={entityClustersDiscovery.groups.map((g, i) => ({
                    key: i,
                    label: (
                      <span>
                        <Tag color={g.polarity === 'positive' ? 'green' : g.polarity === 'negative' ? 'red' : 'orange'} style={{ fontSize: 10 }}>
                          {g.polarity} · {g.count}
                        </Tag>
                        {g.name}
                        <span style={{ color: '#999', fontSize: 11, marginLeft: 8 }}>avg {g.avg_score?.toFixed(2)}</span>
                      </span>
                    ),
                    children: <div>
                      {g.summary && <div style={{ fontSize: 12, color: '#555', marginBottom: 8 }}>{g.summary}</div>}
                      {g.quotes?.map((q, qi) => (
                        <div key={qi} style={{ fontSize: 11, color: '#666', marginBottom: 6, paddingLeft: 8, borderLeft: `2px solid ${g.polarity === 'positive' ? '#52c41a' : g.polarity === 'negative' ? '#ff4d4f' : '#faad14'}` }}>
                          <div>"{q.text}"</div>
                          {q.url && <a href={q.url} target="_blank" rel="noreferrer" style={{ fontSize: 10, color: '#1890ff' }}>Source thread</a>}
                        </div>
                      ))}
                    </div>,
                  }))} />
                </Card>
              </Col>
            </Row>
          )}
        </>
      )}

      {/* Sentiment by Topic — collapsible */}
      <Collapse defaultActiveKey={['topic']} style={{ marginBottom: 16 }}
        items={[{
          key: 'topic',
          label: <span style={{ fontWeight: 600 }}>Sentiment by Topic</span>,
          children: (
            <Spin spinning={topicLoading}>
              {topicData.filter(t => t.topic !== '_untagged').length > 0 && (
                <div style={{ marginBottom: 16 }}>
                  <ReactECharts option={topicBarOption} style={{ height: Math.min(500, Math.max(200, topicData.filter(t => t.topic !== '_untagged').slice(0, 25).length * 22 + 60)) }} />
                </div>
              )}
              <Table dataSource={topicData} columns={topicColumns} rowKey="topic"
                size="small" pagination={{ pageSize: 30, showSizeChanger: true }}
                scroll={{ x: 'max-content' }} />
            </Spin>
          ),
        }]} />


      {/* Context detail drawer */}
      <Drawer open={ctxDrawerOpen} onClose={() => setCtxDrawerOpen(false)} width={600}
        title={ctxDrawerTitle}>
        <List size="small" dataSource={ctxDrawerItems}
          renderItem={item => (
            <List.Item>
              <div style={{ width: '100%' }}>
                <Tag color={COLORS[item.sentiment]}>{item.sentiment}</Tag>
                <span style={{ fontWeight: 500, marginRight: 8 }}>{item.score?.toFixed(2)}</span>
                <div style={{ marginTop: 4, color: '#555', fontSize: 13 }}>{item.context}</div>
                {item.source_url && <a href={item.source_url} target="_blank" rel="noreferrer" style={{ fontSize: 11 }}>Source</a>}
              </div>
            </List.Item>
          )} />
      </Drawer>

      {/* Posts modal — from donut click */}
      <Modal open={postsModalOpen} onCancel={() => setPostsModalOpen(false)} footer={null}
        width={900} title={postsModalTitle}>
        <Input.Search placeholder="Search contexts..." allowClear
          value={postsModalSearch} onChange={e => setPostsModalSearch(e.target.value)}
          style={{ marginBottom: 12, width: 300 }} />
        <Table dataSource={filteredModalData} columns={modalColumns} rowKey={(_, i) => i}
          size="small" pagination={{ pageSize: 20, showSizeChanger: true, showTotal: t => `${t} items` }}
          scroll={{ y: 500 }} />
      </Modal>

      {/* Cluster threads drawer */}
      <Drawer
        open={clusterDrawerOpen}
        onClose={() => { setClusterDrawerOpen(false); setExpandedThread(null) }}
        width={850}
        title={<span>{clusterDrawerTitle} <Tag>{clusterDrawerThreads.length} threads</Tag></span>}
      >
        <Input.Search
          placeholder="Search threads and comments..."
          allowClear
          value={clusterDrawerSearch}
          onChange={e => setClusterDrawerSearch(e.target.value)}
          style={{ marginBottom: 12, width: 350 }}
        />
        {clusterDrawerLoading ? (
          <div style={{ textAlign: 'center', padding: 60 }}><Spin tip="Loading threads..." /></div>
        ) : clusterDrawerThreads.length === 0 ? (
          <Empty description="No thread data found" />
        ) : (
          <div style={{ maxHeight: 'calc(100vh - 180px)', overflowY: 'auto' }}>
            {clusterDrawerThreads
              .filter(t => {
                if (!clusterDrawerSearch) return true
                const q = clusterDrawerSearch.toLowerCase()
                const text = `${t.title} ${t.body} ${(t.comments || []).map(c => c.body).join(' ')}`.toLowerCase()
                return text.includes(q)
              })
              .map((t, idx) => {
                const isExpanded = expandedThread === idx
                return (
                  <Card key={idx} size="small" style={{ marginBottom: 8 }}
                    title={
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <a href={t.source_url} target="_blank" rel="noopener noreferrer"
                          style={{ fontSize: 13, fontWeight: 600, flex: 1 }}
                          onClick={e => e.stopPropagation()}>
                          {t.title || '(no title)'}
                        </a>
                        <LinkOutlined style={{ fontSize: 11, color: '#999' }} />
                      </div>
                    }
                    extra={
                      <span style={{ fontSize: 11, color: '#999', whiteSpace: 'nowrap' }}>
                        {t.subreddit && `r/${t.subreddit}`}
                        {t.author && ` · u/${t.author}`}
                        {t.score != null && ` · ▲${t.score}`}
                        {t.num_comments != null && ` · ${t.num_comments} comments`}
                      </span>
                    }
                  >
                    {t.body && (
                      <div style={{
                        fontSize: 12, color: '#555', lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                        maxHeight: isExpanded ? 'none' : 120, overflow: 'hidden', position: 'relative',
                      }}>
                        {t.body}
                        {!isExpanded && t.body.length > 300 && (
                          <div style={{
                            position: 'absolute', bottom: 0, left: 0, right: 0, height: 40,
                            background: 'linear-gradient(transparent, #fff)',
                          }} />
                        )}
                      </div>
                    )}
                    {!isExpanded && t.body?.length > 300 && (
                      <a onClick={() => setExpandedThread(idx)} style={{ fontSize: 11 }}>Show more</a>
                    )}
                    {isExpanded && (
                      <a onClick={() => setExpandedThread(null)} style={{ fontSize: 11 }}>Show less</a>
                    )}
                    {t.comments?.length > 0 && (
                      <Collapse size="small" ghost style={{ marginTop: 8 }} items={[{
                        key: 'comments',
                        label: <span style={{ fontSize: 12, color: '#888' }}>Comments ({t.comments.length})</span>,
                        children: (
                          <div style={{ maxHeight: 400, overflowY: 'auto' }}>
                            {t.comments.map((c, ci) => (
                              <div key={ci} style={{
                                marginLeft: Math.min((c.depth || 0) * 16, 64),
                                padding: '4px 8px', marginBottom: 4,
                                borderLeft: '2px solid #ddd', fontSize: 12,
                              }}>
                                <div style={{ fontSize: 11, color: '#999', marginBottom: 2 }}>
                                  u/{c.author || 'anon'} · ▲{c.score || 0}
                                </div>
                                <div style={{ color: '#555', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                                  {c.body}
                                </div>
                              </div>
                            ))}
                          </div>
                        ),
                      }]} />
                    )}
                  </Card>
                )
              })}
          </div>
        )}
      </Drawer>
    </Spin>
  )
}
