import { useEffect, useState, useCallback, useMemo } from 'react'
import { Card, Spin, Tag, Button, Select, Input, Radio, Space, Typography, DatePicker, Divider, Badge, Tooltip, message } from 'antd'
import { ThunderboltOutlined, EditOutlined, ClearOutlined, SwapOutlined, DownOutlined, RightOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import ExportHtmlButton from '../components/ExportHtmlButton'

const { Text, Paragraph } = Typography
const { TextArea } = Input
const { RangePicker } = DatePicker

const DEFAULT_PROMPT = `Compare these two sets of social media posts and identify:
1. **Shifts in sentiment**: How has overall sentiment changed? What specific topics became more positive or negative?
2. **Emerging themes**: What new themes or concerns appeared in Period B that were not present in Period A?
3. **Declining themes**: What topics from Period A have diminished or disappeared?
4. **Key changes**: What are the most significant differences between the two periods?

Provide a structured comparison with specific examples and post references.`

function FilterLabel({ filters }) {
  const parts = []
  if (filters.comparison_type === 'entity') {
    if (filters.entity_a) parts.push(`${filters.entity_a} vs ${filters.entity_b}`)
  } else {
    if (filters.period_a) parts.push(`A: ${filters.period_a.from}→${filters.period_a.to}`)
    if (filters.period_b) parts.push(`B: ${filters.period_b.from}→${filters.period_b.to}`)
  }
  if (filters.subreddits?.length) parts.push(`r/${filters.subreddits.join(', r/')}`)
  if (filters.entities?.length) parts.push(`Entity: ${filters.entities.join(', ')}`)
  if (filters.topics?.length) parts.push(`Topics: ${filters.topics.join(', ')}`)
  return parts.length ? (
    <span style={{ fontSize: 11, color: '#666' }}>{parts.join(' · ')}</span>
  ) : <span style={{ fontSize: 11, color: '#999' }}>No filters</span>
}

function ResultSection({ label, content, color }) {
  if (!content) return null
  const items = Array.isArray(content) ? content : [content]
  return (
    <div style={{ marginBottom: 10 }}>
      <Text strong style={{ fontSize: 12, color }}>{label}</Text>
      {items.map((item, i) => (
        <Paragraph key={i} style={{ fontSize: 12, margin: '2px 0 0 0', whiteSpace: 'pre-wrap' }}>
          {typeof item === 'string' ? item : JSON.stringify(item)}
        </Paragraph>
      ))}
    </div>
  )
}

function RunBox({ run, defaultOpen }) {
  const [detail, setDetail] = useState(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(defaultOpen)

  useEffect(() => {
    if (open && !detail) {
      setLoading(true)
      api.get(`/analysis/comparison-run-detail/${run.id}`)
        .then(r => setDetail(r.data))
        .catch(() => {})
        .finally(() => setLoading(false))
    }
  }, [open, detail, run.id])

  const r = detail?.result || {}
  const ts = run.created_at?.replace('T', ' ').slice(0, 19)
  const isEntity = (run.filters?.comparison_type || run.comparison_type) === 'entity'

  return (
    <Card size="small" style={{ marginBottom: 8, borderLeft: `3px solid ${run.status === 'done' ? '#52c41a' : '#ff4d4f'}` }}
      bodyStyle={{ padding: open ? '8px 12px' : 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: open ? 0 : '8px 12px', cursor: 'pointer' }}
        onClick={() => setOpen(!open)}>
        {open ? <DownOutlined style={{ fontSize: 10 }} /> : <RightOutlined style={{ fontSize: 10 }} />}
        <Tag color={isEntity ? 'purple' : 'blue'} style={{ margin: 0, fontSize: 11 }}>
          {isEntity ? 'Entity Comparison' : 'Period Comparison'}
        </Tag>
        <div style={{ flex: 1 }}><FilterLabel filters={run.filters || {}} /></div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>{ts}</Text><br/>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {run.post_count_a}+{run.post_count_b} posts · {run.model_used}
          </Text>
        </div>
      </div>
      {open && (
        <Spin spinning={loading}>
          <div style={{ marginTop: 8, background: '#fafafa', padding: 12, borderRadius: 4 }}>
            <ResultSection label="Summary" content={r.summary} color="#1677ff" />
            {isEntity ? (
              <>
                <ResultSection label={`${run.filters?.entity_a || 'Entity A'} Profile`} content={r.entity_a_profile} color="#52c41a" />
                <ResultSection label={`${run.filters?.entity_b || 'Entity B'} Profile`} content={r.entity_b_profile} color="#fa8c16" />
                <ResultSection label="Key Differences" content={r.key_differences} color="#eb2f96" />
                <ResultSection label="Shared Themes" content={r.shared_themes} color="#722ed1" />
              </>
            ) : (
              <>
                <ResultSection label="Period A Profile" content={r.period_a_profile} color="#8c8c8c" />
                <ResultSection label="Period B Profile" content={r.period_b_profile} color="#d4a843" />
                <ResultSection label="Key Changes" content={r.key_changes} color="#eb2f96" />
                <ResultSection label="Emerging Themes" content={r.emerging_themes} color="#52c41a" />
                <ResultSection label="Declining Themes" content={r.declining_themes} color="#ff4d4f" />
              </>
            )}
          </div>
        </Spin>
      )}
    </Card>
  )
}

export default function PeriodComparison() {
  const { filters, projectId, runId, runs } = useOutletContext()
  const [filterData, setFilterData] = useState({ items: [], subreddits: [], entities: [] })
  const [filterLoading, setFilterLoading] = useState(false)

  // Volume chart
  const [xAxis, setXAxis] = useState('tag')
  const [selectedSubs, setSelectedSubs] = useState([])
  const [selectedEntities, setSelectedEntities] = useState([])
  const [useConsolidated, setUseConsolidated] = useState(false)

  // Comparison
  const [compType, setCompType] = useState('period')
  const [rangeA, setRangeA] = useState(null)
  const [rangeB, setRangeB] = useState(null)
  const [entityA, setEntityA] = useState(null)
  const [entityB, setEntityB] = useState(null)
  const [selectedTopics, setSelectedTopics] = useState([])
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT)
  const [promptEditing, setPromptEditing] = useState(false)
  const [model, setModel] = useState('gpt-5.4-mini')

  // Runs
  const [pastRuns, setPastRuns] = useState([])
  const [runsLoading, setRunsLoading] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)

  const currentRun = useMemo(() => (runs || []).find(r => r.id === runId), [runs, runId])
  const hasConsolidated = currentRun?.has_consolidated_tags === 1

  // Load volume data
  useEffect(() => {
    if (!runId) return
    setFilterLoading(true)
    api.get('/analysis/comparison-volume', {
      params: {
        run_id: runId,
        x_axis: xAxis,
        subreddits: selectedSubs.join(','),
        entities: selectedEntities.join(','),
        use_consolidated: useConsolidated,
      }
    }).then(r => setFilterData(r.data || { items: [], subreddits: [], entities: [] }))
      .catch(() => setFilterData({ items: [], subreddits: [], entities: [] }))
      .finally(() => setFilterLoading(false))
  }, [runId, xAxis, selectedSubs, selectedEntities, useConsolidated])

  // Load past runs
  useEffect(() => {
    if (!runId) return
    setRunsLoading(true)
    api.get('/analysis/comparison-runs', { params: { run_id: runId } })
      .then(r => setPastRuns(r.data || []))
      .catch(() => setPastRuns([]))
      .finally(() => setRunsLoading(false))
  }, [runId])

  const volumeItems = filterData.items || []

  const barOpt = {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { left: 160, right: 20, top: 10, bottom: 20 },
    xAxis: { type: 'value', name: 'Posts' },
    yAxis: {
      type: 'category',
      data: volumeItems.slice(0, 30).map(i => i.name).reverse(),
      axisLabel: { width: 140, overflow: 'truncate', fontSize: 11 },
    },
    series: [{
      type: 'bar',
      data: volumeItems.slice(0, 30).map(i => i.count).reverse(),
      itemStyle: { color: '#d4a843' },
    }],
  }

  const canCompare = compType === 'entity'
    ? (entityA && entityB && entityA !== entityB)
    : (rangeA?.length === 2 && rangeB?.length === 2)

  const runComparison = async () => {
    if (!runId || !canCompare) return
    setAnalyzing(true)
    try {
      const body = {
        run_id: runId,
        comparison_type: compType,
        prompt,
        model,
        filters: {
          subreddits: selectedSubs,
          topics: selectedTopics,
          entities: selectedEntities,
          use_consolidated: useConsolidated,
        },
      }
      if (compType === 'entity') {
        body.entity_a = entityA
        body.entity_b = entityB
      } else {
        body.period_a = { from: rangeA[0].format('YYYY-MM-DD'), to: rangeA[1].format('YYYY-MM-DD') }
        body.period_b = { from: rangeB[0].format('YYYY-MM-DD'), to: rangeB[1].format('YYYY-MM-DD') }
      }
      const r = await api.post('/analysis/comparison-analyze', body, { timeout: 300000 })
      message.success(`Comparison complete — ${r.data.post_count_a}+${r.data.post_count_b} posts`)
      const runsR = await api.get('/analysis/comparison-runs', { params: { run_id: runId } })
      setPastRuns(runsR.data || [])
    } catch (e) {
      message.error(e.response?.data?.detail || 'Comparison failed')
    } finally {
      setAnalyzing(false)
    }
  }

  return (
    <div style={{ display: 'flex', gap: 16 }}>
      {/* Filter sidebar */}
      <div style={{ width: 240, flexShrink: 0 }}>
        <Card size="small" title="Filters" bodyStyle={{ padding: '8px 12px' }}>
          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
            Subreddits ({filterData.subreddits?.length || 0})
          </Text>
          <Select mode="multiple" size="small" style={{ width: '100%', marginBottom: 12 }}
            placeholder="All subreddits" value={selectedSubs} onChange={setSelectedSubs}
            maxTagCount={2}
            options={(filterData.subreddits || []).map(s => ({ value: s.name, label: `r/${s.name} (${s.count})` }))}
            allowClear />

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
            Entities ({filterData.entities?.length || 0})
          </Text>
          <Select mode="multiple" size="small" style={{ width: '100%', marginBottom: 12 }}
            placeholder="All entities" value={selectedEntities} onChange={setSelectedEntities}
            maxTagCount={2}
            options={(filterData.entities || []).slice(0, 40).map(e => ({ value: e.name, label: `${e.name} (${e.count})` }))}
            allowClear />

          {(selectedSubs.length > 0 || selectedEntities.length > 0) && (
            <Button size="small" icon={<ClearOutlined />}
              onClick={() => { setSelectedSubs([]); setSelectedEntities([]) }} block>
              Clear Filters
            </Button>
          )}
        </Card>
      </div>

      {/* Main content */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <span style={{ fontWeight: 600, fontSize: 16 }}>Period &amp; Entity Comparison</span>
          <ExportHtmlButton page="comparison" params={{ run_id: runId, project_id: projectId }} />
        </div>

        {/* Volume chart */}
        <Card size="small" style={{ marginBottom: 16 }}
          title={<span>Post Volume by
            <Radio.Group size="small" value={xAxis} onChange={e => setXAxis(e.target.value)}
              style={{ marginLeft: 8 }}>
              <Radio.Button value="tag">Tag</Radio.Button>
              <Radio.Button value="keyword">Keyword</Radio.Button>
              <Radio.Button value="phrase">Phrase</Radio.Button>
            </Radio.Group>
            {hasConsolidated && xAxis === 'tag' && (
              <Button size="small" type={useConsolidated ? 'primary' : 'default'}
                onClick={() => setUseConsolidated(!useConsolidated)}
                style={{ marginLeft: 8, fontSize: 11 }}>
                Consolidated
              </Button>
            )}
          </span>}>
          <Spin spinning={filterLoading}>
            {volumeItems.length > 0 ? (
              <ReactECharts option={barOpt}
                style={{ height: Math.max(300, Math.min(30, volumeItems.length) * 24 + 40) }} />
            ) : (
              <div style={{ textAlign: 'center', padding: 40, color: '#999' }}>
                {runId ? 'No data for current filters' : 'Select an analysis run'}
              </div>
            )}
          </Spin>
        </Card>

        <Divider style={{ margin: '12px 0' }} />

        {/* Comparison setup */}
        <Card size="small" style={{ marginBottom: 16 }}
          title={<span>LLM Comparison
            <Radio.Group size="small" value={compType} onChange={e => setCompType(e.target.value)}
              style={{ marginLeft: 12 }}>
              <Radio.Button value="period">Period vs Period</Radio.Button>
              <Radio.Button value="entity">Entity vs Entity</Radio.Button>
            </Radio.Group>
          </span>}
          extra={
            <Space>
              <Select size="small" value={model} onChange={setModel} style={{ width: 130 }}
                options={[
                  { value: 'gpt-4.1-nano', label: 'gpt-4.1-nano' },
                  { value: 'gpt-4.1-mini', label: 'gpt-4.1-mini' },
                  { value: 'gpt-4.1', label: 'gpt-4.1' },
                  { value: 'gpt-5-mini', label: 'gpt-5-mini' },
                  { value: 'gpt-5.4-mini', label: 'gpt-5.4-mini' },
                  { value: 'gpt-5.1', label: 'gpt-5.1' },
                ]} />
              <Button type="primary" icon={<ThunderboltOutlined />}
                loading={analyzing} disabled={!runId || !canCompare}
                onClick={runComparison}>
                Compare
              </Button>
            </Space>
          }>
          {/* Period or Entity selectors */}
          {compType === 'period' ? (
            <Space wrap size={12} style={{ marginBottom: 12 }}>
              <div>
                <div style={{ fontSize: 11, color: '#888', marginBottom: 2 }}>Period A (baseline)</div>
                <RangePicker value={rangeA} onChange={setRangeA} size="small" />
              </div>
              <SwapOutlined style={{ fontSize: 16, color: '#d4a843', marginTop: 14 }} />
              <div>
                <div style={{ fontSize: 11, color: '#888', marginBottom: 2 }}>Period B (comparison)</div>
                <RangePicker value={rangeB} onChange={setRangeB} size="small" />
              </div>
              {selectedEntities.length > 0 && (
                <Tag color="blue" style={{ marginTop: 14 }}>
                  Entity focus: {selectedEntities.join(', ')}
                </Tag>
              )}
            </Space>
          ) : (
            <Space wrap size={12} style={{ marginBottom: 12 }}>
              <div>
                <div style={{ fontSize: 11, color: '#888', marginBottom: 2 }}>Entity A</div>
                <Select size="small" style={{ width: 200 }} placeholder="Select entity A"
                  showSearch value={entityA} onChange={setEntityA}
                  options={(filterData.entities || []).slice(0, 50).map(e => ({ value: e.name, label: `${e.name} (${e.count})` }))} />
              </div>
              <SwapOutlined style={{ fontSize: 16, color: '#722ed1', marginTop: 14 }} />
              <div>
                <div style={{ fontSize: 11, color: '#888', marginBottom: 2 }}>Entity B</div>
                <Select size="small" style={{ width: 200 }} placeholder="Select entity B"
                  showSearch value={entityB} onChange={setEntityB}
                  options={(filterData.entities || []).slice(0, 50).map(e => ({ value: e.name, label: `${e.name} (${e.count})` }))} />
              </div>
            </Space>
          )}

          {/* Prompt */}
          <div style={{ marginTop: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
              <Text type="secondary" style={{ fontSize: 11 }}>Prompt</Text>
              <Button size="small" type="text" icon={<EditOutlined />}
                onClick={() => setPromptEditing(!promptEditing)}
                style={{ fontSize: 10 }} />
            </div>
            {promptEditing ? (
              <TextArea value={prompt} onChange={e => setPrompt(e.target.value)}
                rows={6} style={{ fontFamily: 'monospace', fontSize: 12 }} />
            ) : (
              <Paragraph style={{ fontSize: 11, whiteSpace: 'pre-wrap', margin: 0, color: '#777',
                maxHeight: 60, overflow: 'auto', background: '#fafafa', padding: '4px 8px', borderRadius: 4 }}>
                {prompt.slice(0, 200)}{prompt.length > 200 ? '...' : ''}
              </Paragraph>
            )}
          </div>
        </Card>

        {/* Past runs */}
        <Spin spinning={runsLoading || analyzing}>
          <div style={{ marginBottom: 8, fontWeight: 500, fontSize: 14 }}>
            Comparison Runs ({pastRuns.length})
          </div>
          {pastRuns.length === 0 && !runsLoading && !analyzing && (
            <Card size="small" style={{ textAlign: 'center', color: '#999', padding: 24 }}>
              No comparison runs yet. Select periods or entities and click Compare.
            </Card>
          )}
          {pastRuns.map((run, i) => (
            <RunBox key={run.id} run={run} defaultOpen={i === 0} />
          ))}
        </Spin>
      </div>
    </div>
  )
}
