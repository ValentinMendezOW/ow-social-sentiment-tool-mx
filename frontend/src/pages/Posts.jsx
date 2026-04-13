import { useEffect, useState, useCallback, useMemo } from 'react'
import { Card, Table, Tag, Input, Select, Space, Spin, Modal, Descriptions, Badge, Tooltip, Progress, Button, Radio, Typography, DatePicker } from 'antd'
import { RedditOutlined, GlobalOutlined, LinkOutlined, InfoCircleOutlined, DownloadOutlined, ClearOutlined, SearchOutlined } from '@ant-design/icons'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import ExportHtmlButton from '../components/ExportHtmlButton'

const { Text, Paragraph } = Typography
const { RangePicker } = DatePicker

const SENTIMENT_COLORS = { positive: 'green', negative: 'red', neutral: 'default', mixed: 'orange' }
const SOURCE_ICONS = { reddit: <RedditOutlined />, news: <GlobalOutlined /> }

export default function Posts() {
  const { filters, projectId, runId } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState({ total: 0, posts: [] })
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [detail, setDetail] = useState(null)
  const [exporting, setExporting] = useState(false)
  const [filterOpts, setFilterOpts] = useState({ subreddits: [], sentiments: [], intents: [], topics: [], entities: [] })

  // Rich filters
  const [search, setSearch] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [sentimentFilter, setSentimentFilter] = useState(null)
  const [intentFilter, setIntentFilter] = useState(null)
  const [subredditFilter, setSubredditFilter] = useState(null)
  const [entityFilter, setEntityFilter] = useState(null)
  const [topicFilter, setTopicFilter] = useState(null)
  const [dateRange, setDateRange] = useState(null)
  const [sortBy, setSortBy] = useState('date')
  const [sortDir, setSortDir] = useState('desc')

  // Load filter options
  useEffect(() => {
    if (!projectId) return
    api.get('/analysis/posts-filter-options', { params: { project_id: projectId, run_id: runId || undefined } })
      .then(r => setFilterOpts(r.data || {}))
      .catch(() => {})
  }, [projectId, runId])

  // Load posts
  const load = useCallback(() => {
    if (!projectId) return
    setLoading(true)
    const p = { project_id: projectId, page, page_size: pageSize, sort_by: sortBy, sort_dir: sortDir }
    if (runId) p.run_id = runId
    if (search) p.keyword = search
    if (sentimentFilter) p.sentiment = sentimentFilter
    if (intentFilter) p.intent = intentFilter
    if (subredditFilter) p.subreddit = subredditFilter
    if (entityFilter) p.entity_name = entityFilter
    if (topicFilter) p.topic_name = topicFilter
    if (dateRange?.length === 2) {
      p.date_from = dateRange[0].format('YYYY-MM-DD')
      p.date_to = dateRange[1].format('YYYY-MM-DD')
    } else if (filters.dateRange?.length === 2) {
      p.date_from = filters.dateRange[0].format('YYYY-MM-DD')
      p.date_to = filters.dateRange[1].format('YYYY-MM-DD')
    }

    api.get('/analysis/posts-filtered', { params: p })
      .then(r => setData(r.data || { total: 0, posts: [] }))
      .catch(() => setData({ total: 0, posts: [] }))
      .finally(() => setLoading(false))
  }, [projectId, runId, page, pageSize, search, sentimentFilter, intentFilter, subredditFilter,
      entityFilter, topicFilter, dateRange, filters.dateRange, sortBy, sortDir])

  useEffect(() => { load() }, [load])
  useEffect(() => { setPage(1) }, [search, sentimentFilter, intentFilter, subredditFilter, entityFilter, topicFilter, dateRange, sortBy, sortDir])

  const activeFilterCount = [sentimentFilter, intentFilter, subredditFilter, entityFilter, topicFilter, search,
    dateRange?.length === 2 ? 'date' : null].filter(Boolean).length

  const clearAll = () => {
    setSentimentFilter(null); setIntentFilter(null); setSubredditFilter(null)
    setEntityFilter(null); setTopicFilter(null); setDateRange(null)
    setSearch(''); setSearchInput('')
  }

  const showDetail = (postId) => {
    api.get(`/posts/${postId}`, { params: { project_id: projectId } })
      .then(r => setDetail(r.data))
      .catch(() => {})
  }

  const exportAll = async () => {
    setExporting(true)
    try {
      const allPosts = []
      let pg = 1
      const batchSize = 100
      while (true) {
        const p = { page: pg, page_size: batchSize, project_id: projectId, sort_by: sortBy, sort_dir: sortDir }
        if (runId) p.run_id = runId
        if (search) p.keyword = search
        if (sentimentFilter) p.sentiment = sentimentFilter
        if (intentFilter) p.intent = intentFilter
        if (subredditFilter) p.subreddit = subredditFilter
        if (entityFilter) p.entity_name = entityFilter
        if (topicFilter) p.topic_name = topicFilter
        if (dateRange?.length === 2) {
          p.date_from = dateRange[0].format('YYYY-MM-DD')
          p.date_to = dateRange[1].format('YYYY-MM-DD')
        }
        const r = await api.get('/analysis/posts-filtered', { params: p })
        const posts = r.data?.posts || []
        allPosts.push(...posts)
        if (allPosts.length >= (r.data?.total || 0) || posts.length < batchSize) break
        pg++
      }
      const headers = ['id', 'title', 'subreddit', 'source_type', 'sentiment_label', 'sentiment_score', 'intent', 'score', 'num_comments', 'date', 'author', 'source_url', 'summary']
      const rows = allPosts.map(p => headers.map(h => String(p[h] ?? '').replace(/"/g, '""')))
      const csv = [headers.join(','), ...rows.map(r => r.map(c => `"${c}"`).join(','))].join('\n')
      const blob = new Blob([csv], { type: 'text/csv' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = `posts_export_${new Date().toISOString().slice(0, 10)}.csv`; a.click()
      URL.revokeObjectURL(url)
    } catch { /* ignore */ }
    setExporting(false)
  }

  const columns = [
    {
      title: 'Source', dataIndex: 'source_type', width: 55, align: 'center',
      render: v => <span style={{ fontSize: 16 }}>{SOURCE_ICONS[v] || <LinkOutlined />}</span>,
    },
    {
      title: 'Title', dataIndex: 'title', ellipsis: true,
      render: (t, r) => (
        <div>
          <a onClick={() => showDetail(r.id)} style={{ cursor: 'pointer', fontWeight: 500 }}>
            {t || r.snippet?.slice(0, 80) || '(no title)'}
          </a>
          {r.summary && (
            <div style={{ fontSize: 11, color: '#888', marginTop: 2, lineHeight: '1.3' }}>
              {r.summary.slice(0, 120)}{r.summary.length > 120 ? '...' : ''}
            </div>
          )}
        </div>
      ),
    },
    {
      title: 'Subreddit', dataIndex: 'subreddit', width: 130,
      render: v => v ? <Tag style={{ cursor: 'pointer' }}
        onClick={e => { e.stopPropagation(); setSubredditFilter(v) }}>r/{v}</Tag> : '—',
    },
    {
      title: 'Sentiment', key: 'sentiment', width: 100, align: 'center',
      render: (_, r) => r.sentiment_label ? (
        <Tag color={SENTIMENT_COLORS[r.sentiment_label]}
          style={{ cursor: 'pointer' }}
          onClick={e => { e.stopPropagation(); setSentimentFilter(r.sentiment_label) }}>
          {r.sentiment_label}
        </Tag>
      ) : <Tag>—</Tag>,
    },
    {
      title: 'Score', dataIndex: 'sentiment_score', width: 70, align: 'right',
      render: v => v != null ? (
        <span style={{ color: v > 0.1 ? '#52c41a' : v < -0.1 ? '#ff4d4f' : '#d4a843', fontWeight: 600 }}>
          {v.toFixed(2)}
        </span>
      ) : '—',
    },
    {
      title: 'Intent', dataIndex: 'intent', width: 100, align: 'center',
      render: v => v ? <Tag color="blue" style={{ cursor: 'pointer', fontSize: 11 }}
        onClick={e => { e.stopPropagation(); setIntentFilter(v) }}>{v}</Tag> : '—',
    },
    {
      title: <Tooltip title="Reddit score">↑</Tooltip>, dataIndex: 'score', width: 55, align: 'right',
      sorter: true,
    },
    {
      title: <Tooltip title="Comments">💬</Tooltip>, dataIndex: 'num_comments', width: 55, align: 'right',
      sorter: true,
    },
    {
      title: 'Date', dataIndex: 'date', width: 100,
      render: v => v ? v.slice(0, 10) : '—',
      sorter: true,
    },
    {
      title: '', key: 'link', width: 35,
      render: (_, r) => r.source_url ? (
        <a href={r.source_url} target="_blank" rel="noreferrer"
          onClick={e => e.stopPropagation()}>↗</a>
      ) : null,
    },
  ]

  const handleTableChange = (_pagination, _filters, sorter) => {
    if (sorter.field) {
      const map = { date: 'date', score: 'score', num_comments: 'comments', sentiment_score: 'sentiment' }
      setSortBy(map[sorter.field] || 'date')
      setSortDir(sorter.order === 'ascend' ? 'asc' : 'desc')
    }
  }

  return (
    <div style={{ display: 'flex', gap: 16 }}>
      {/* Filter sidebar */}
      <div style={{ width: 240, flexShrink: 0 }}>
        <Card size="small" title={<span>Filters {activeFilterCount > 0 && <Badge count={activeFilterCount} size="small" style={{ marginLeft: 4 }} />}</span>}
          bodyStyle={{ padding: '8px 12px' }}>

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Search</Text>
          <Input.Search size="small" placeholder="Search title & content..."
            value={searchInput} onChange={e => setSearchInput(e.target.value)}
            onSearch={v => setSearch(v)} allowClear onClear={() => setSearch('')}
            style={{ marginBottom: 12 }} />

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Sentiment</Text>
          <Select size="small" style={{ width: '100%', marginBottom: 12 }}
            placeholder="All sentiments" value={sentimentFilter} onChange={setSentimentFilter} allowClear
            options={(filterOpts.sentiments || []).map(s => ({ value: s.name, label: `${s.name} (${s.count})` }))} />

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Intent</Text>
          <Select size="small" style={{ width: '100%', marginBottom: 12 }}
            placeholder="All intents" value={intentFilter} onChange={setIntentFilter} allowClear
            options={(filterOpts.intents || []).map(i => ({ value: i.name, label: `${i.name} (${i.count})` }))} />

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
            Subreddit ({filterOpts.subreddits?.length || 0})
          </Text>
          <Select size="small" style={{ width: '100%', marginBottom: 12 }} showSearch
            placeholder="All subreddits" value={subredditFilter} onChange={setSubredditFilter} allowClear
            options={(filterOpts.subreddits || []).map(s => ({ value: s.name, label: `r/${s.name} (${s.count})` }))} />

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
            Entity ({filterOpts.entities?.length || 0})
          </Text>
          <Select size="small" style={{ width: '100%', marginBottom: 12 }} showSearch
            placeholder="All entities" value={entityFilter} onChange={setEntityFilter} allowClear
            options={(filterOpts.entities || []).slice(0, 40).map(e => ({ value: e.name, label: `${e.name} (${e.count})` }))} />

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
            Topic ({filterOpts.topics?.length || 0})
          </Text>
          <Select size="small" style={{ width: '100%', marginBottom: 12 }} showSearch
            placeholder="All topics" value={topicFilter} onChange={setTopicFilter} allowClear
            options={(filterOpts.topics || []).slice(0, 40).map(t => ({ value: t.name, label: `${t.name} (${t.count})` }))} />

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Date Range</Text>
          <RangePicker size="small" style={{ width: '100%', marginBottom: 12 }}
            value={dateRange} onChange={setDateRange} allowClear />

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Sort</Text>
          <Space size={4} style={{ marginBottom: 12 }}>
            <Select size="small" value={sortBy} onChange={setSortBy} style={{ width: 100 }}
              options={[
                { value: 'date', label: 'Date' },
                { value: 'score', label: 'Score' },
                { value: 'comments', label: 'Comments' },
                { value: 'sentiment', label: 'Sentiment' },
              ]} />
            <Radio.Group size="small" value={sortDir} onChange={e => setSortDir(e.target.value)}>
              <Radio.Button value="desc">↓</Radio.Button>
              <Radio.Button value="asc">↑</Radio.Button>
            </Radio.Group>
          </Space>

          {activeFilterCount > 0 && (
            <Button size="small" icon={<ClearOutlined />} onClick={clearAll} block>
              Clear All ({activeFilterCount})
            </Button>
          )}
        </Card>
      </div>

      {/* Main content */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <Spin spinning={loading}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div style={{ fontWeight: 600, fontSize: 16 }}>
              Posts <Text type="secondary" style={{ fontSize: 13, fontWeight: 400 }}>({data.total})</Text>
            </div>
            <Space>
              {activeFilterCount > 0 && (
                <Space size={4} wrap>
                  {search && <Tag closable onClose={() => { setSearch(''); setSearchInput('') }} color="blue">"{search}"</Tag>}
                  {sentimentFilter && <Tag closable onClose={() => setSentimentFilter(null)} color={SENTIMENT_COLORS[sentimentFilter]}>{sentimentFilter}</Tag>}
                  {intentFilter && <Tag closable onClose={() => setIntentFilter(null)} color="blue">{intentFilter}</Tag>}
                  {subredditFilter && <Tag closable onClose={() => setSubredditFilter(null)}>r/{subredditFilter}</Tag>}
                  {entityFilter && <Tag closable onClose={() => setEntityFilter(null)} color="purple">{entityFilter}</Tag>}
                  {topicFilter && <Tag closable onClose={() => setTopicFilter(null)} color="cyan">{topicFilter}</Tag>}
                </Space>
              )}
              <Button icon={<DownloadOutlined />} size="small" loading={exporting} onClick={exportAll}>
                Export CSV
              </Button>
              <ExportHtmlButton page="posts" params={{ run_id: runId, project_id: projectId, keyword: search || undefined, sentiment: sentimentFilter || undefined, subreddit: subredditFilter || undefined, entity_name: entityFilter || undefined, topic_name: topicFilter || undefined }} />
            </Space>
          </div>

          <Card bodyStyle={{ padding: 0 }}>
            <Table
              dataSource={data.posts} columns={columns} rowKey="id" size="small"
              pagination={{
                current: page, pageSize, total: data.total,
                showSizeChanger: true,
                pageSizeOptions: ['15', '25', '50', '100'],
                onChange: (p, ps) => { setPage(p); setPageSize(ps) },
                showTotal: (total, range) => `${range[0]}-${range[1]} of ${total}`,
              }}
              onChange={handleTableChange}
              onRow={r => ({
                onClick: () => showDetail(r.id),
                style: { cursor: 'pointer' },
              })}
            />
          </Card>
        </Spin>

        <Modal
          open={!!detail} onCancel={() => setDetail(null)} footer={null}
          width={750} title={detail?.title || 'Post Detail'}
        >
          {detail && (
            <Descriptions bordered column={2} size="small">
              <Descriptions.Item label="Source">{detail.source_type}</Descriptions.Item>
              <Descriptions.Item label="Subreddit">{detail.subreddit || '—'}</Descriptions.Item>
              <Descriptions.Item label="Author">{detail.author || '—'}</Descriptions.Item>
              <Descriptions.Item label="Date">{detail.source_created_date || '—'}</Descriptions.Item>
              <Descriptions.Item label="Score">{detail.score ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="Comments">{detail.num_comments ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="Sentiment" span={2}>
                {detail.sentiment ? (
                  <Space>
                    <Badge status={detail.sentiment.label === 'positive' ? 'success' : detail.sentiment.label === 'negative' ? 'error' : 'default'} />
                    <Tag color={SENTIMENT_COLORS[detail.sentiment.label]}>{detail.sentiment.label}</Tag>
                    <span>Score: {detail.sentiment.score}</span>
                    <span>Impact: {detail.sentiment.impact_score}</span>
                  </Space>
                ) : '—'}
              </Descriptions.Item>
              {detail.sentiment?.summary && (
                <Descriptions.Item label="AI Summary" span={2}>
                  <div style={{ fontSize: 13 }}>{detail.sentiment.summary}</div>
                </Descriptions.Item>
              )}
              {detail.sentiment?.intent && (
                <Descriptions.Item label="Intent">
                  <Tag color="blue">{detail.sentiment.intent}</Tag>
                </Descriptions.Item>
              )}
              {detail.sentiment?.audience_type && (
                <Descriptions.Item label="Audience">{detail.sentiment.audience_type}</Descriptions.Item>
              )}
              {(detail.sentiment?.toxicity_score != null || detail.sentiment?.actionability_score != null) && (
                <Descriptions.Item label="Scores" span={2}>
                  <Space size={24}>
                    {detail.sentiment.toxicity_score != null && (
                      <span>Toxicity: <Progress type="circle" size={32} percent={Math.round(detail.sentiment.toxicity_score * 100)}
                        strokeColor={detail.sentiment.toxicity_score > 0.5 ? '#ff4d4f' : '#52c41a'} /></span>
                    )}
                    {detail.sentiment.actionability_score != null && (
                      <span>Actionability: <Progress type="circle" size={32} percent={Math.round(detail.sentiment.actionability_score * 100)}
                        strokeColor="#1890ff" /></span>
                    )}
                  </Space>
                </Descriptions.Item>
              )}
              {detail.sentiment?.narrative_tags?.length > 0 && (
                <Descriptions.Item label="Narratives" span={2}>
                  <Space size={4} wrap>
                    {detail.sentiment.narrative_tags.map(t => <Tag key={t} color="purple">{t}</Tag>)}
                  </Space>
                </Descriptions.Item>
              )}
              {detail.sentiment?.entities?.length > 0 && (
                <Descriptions.Item label="Entities" span={2}>
                  <Space size={4} wrap>
                    {detail.sentiment.entities.map((e, i) => (
                      <Tag key={i} color={e.sentiment === 'positive' ? 'green' : e.sentiment === 'negative' ? 'red' : 'default'}>
                        {e.name} ({e.type})
                      </Tag>
                    ))}
                  </Space>
                </Descriptions.Item>
              )}
              {detail.sentiment?.key_claims?.length > 0 && (
                <Descriptions.Item label="Key Claims" span={2}>
                  <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13 }}>
                    {detail.sentiment.key_claims.map((c, i) => (
                      <li key={i}>{c.claim} {c.verifiable && <Tag color="blue" style={{ fontSize: 10 }}>verifiable</Tag>}</li>
                    ))}
                  </ul>
                </Descriptions.Item>
              )}
              {detail.sentiment?.emotions?.length > 0 && (
                <Descriptions.Item label="Emotions" span={2}>
                  <Space size={4} wrap>
                    {detail.sentiment.emotions.map((e, i) => (
                      <Tag key={i}>{e.emotion} ({(e.intensity * 100).toFixed(0)}%)</Tag>
                    ))}
                  </Space>
                </Descriptions.Item>
              )}
              <Descriptions.Item label="Content" span={2}>
                <div style={{ maxHeight: 250, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: 13 }}>
                  {detail.snippet}
                </div>
              </Descriptions.Item>
              {detail.source_url && (
                <Descriptions.Item label="Link" span={2}>
                  <a href={detail.source_url} target="_blank" rel="noopener noreferrer">{detail.source_url}</a>
                </Descriptions.Item>
              )}
              {detail.job && (
                <>
                  <Descriptions.Item label="Job ID">{detail.job.job_id?.slice(0, 8)}</Descriptions.Item>
                  <Descriptions.Item label="Scraped">{detail.job.scraped_at?.split('T')[0] || '—'}</Descriptions.Item>
                  <Descriptions.Item label="Sources" span={2}>
                    <Space size={4} wrap>
                      {(detail.job.subreddits || []).filter(Boolean).map(s => <Tag key={s}>r/{s}</Tag>)}
                      {(detail.job.search_queries || []).filter(Boolean).map(q => <Tag key={q} color="blue">{q}</Tag>)}
                      {detail.job.sort && <Tag color="default">sort: {detail.job.sort}</Tag>}
                    </Space>
                  </Descriptions.Item>
                </>
              )}
            </Descriptions>
          )}
        </Modal>
      </div>
    </div>
  )
}
