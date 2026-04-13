/**
 * PostsDrawer — Universal click-through drawer that opens from any chart element.
 * Pass filter props to show posts matching that dimension.
 */
import { useEffect, useState } from 'react'
import { Drawer, Table, Tag, Space, Badge, Descriptions, Modal, Empty, Button } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import api from '../api/client'

const SENTIMENT_COLORS = { positive: 'green', negative: 'red', neutral: 'default', mixed: 'orange' }

export default function PostsDrawer({ open, onClose, title, filterParams = {}, projectId = 1, globalFilters = {}, runId }) {
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState({ total: 0, posts: [] })
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState(null)
  const pageSize = 15

  // Merge global filters (keyword, source, dateRange) with chart-specific filterParams
  const mergedParams = { ...filterParams }
  if (globalFilters.keyword && !mergedParams.keyword) mergedParams.keyword = globalFilters.keyword
  if (globalFilters.source && !mergedParams.source) mergedParams.source = globalFilters.source
  if (globalFilters.dateRange?.length === 2) {
    if (!mergedParams.date_from) mergedParams.date_from = globalFilters.dateRange[0].format('YYYY-MM-DD')
    if (!mergedParams.date_to) mergedParams.date_to = globalFilters.dateRange[1].format('YYYY-MM-DD')
  }

  useEffect(() => {
    if (!open) return
    setPage(1)
  }, [open, JSON.stringify(mergedParams)])

  useEffect(() => {
    if (!open) return
    setLoading(true)
    api.get('/analysis/posts-filtered', {
      params: { project_id: projectId, page, page_size: pageSize, ...mergedParams, ...(runId ? { run_id: runId } : {}) }
    }).then(r => {
      setData(r.data || { total: 0, posts: [] })
      setLoading(false)
    }).catch(() => {
      setData({ total: 0, posts: [] })
      setLoading(false)
    })
  }, [open, page, JSON.stringify(filterParams)])

  const downloadCSV = () => {
    if (!data.posts?.length) return
    const headers = ['title', 'subreddit', 'sentiment_label', 'intent', 'score', 'num_comments', 'date', 'source_url']
    const rows = data.posts.map(p => headers.map(h => `"${String(p[h] || '').replace(/"/g, '""')}"`).join(','))
    const csv = [headers.join(','), ...rows].join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = 'posts_export.csv'; a.click()
    URL.revokeObjectURL(url)
  }

  const columns = [
    {
      title: 'Title', dataIndex: 'title', ellipsis: true,
      render: (t, r) => (
        <a onClick={() => setDetail(r)} style={{ cursor: 'pointer' }}>
          {t || r.snippet?.slice(0, 80) || '(no title)'}
        </a>
      ),
    },
    { title: 'Subreddit', dataIndex: 'subreddit', width: 120, render: v => v ? <Tag>r/{v}</Tag> : '—' },
    {
      title: 'Sentiment', dataIndex: 'sentiment_label', width: 100,
      render: s => s ? <Tag color={SENTIMENT_COLORS[s]}>{s}</Tag> : '—',
    },
    { title: 'Intent', dataIndex: 'intent', width: 100, render: v => v ? <Tag color="blue">{v}</Tag> : '—' },
    { title: 'Score', dataIndex: 'score', width: 60, align: 'right' },
    { title: 'Date', dataIndex: 'date', width: 100, render: v => v ? v.split('T')[0] : '—' },
  ]

  // Build human-readable active filter tags
  const filterTags = []
  const mp = mergedParams
  if (mp.keyword) filterTags.push({ label: `Keyword: ${mp.keyword}`, color: 'blue' })
  if (mp.source) filterTags.push({ label: `Source: ${mp.source}`, color: 'cyan' })
  if (mp.sentiment) filterTags.push({ label: `Sentiment: ${mp.sentiment}`, color: SENTIMENT_COLORS[mp.sentiment] || 'default' })
  if (mp.entity) filterTags.push({ label: `Entity: ${mp.entity}`, color: 'purple' })
  if (mp.topic_names) filterTags.push({ label: `Topics: ${mp.topic_names}`, color: 'geekblue' })
  if (mp.intent) filterTags.push({ label: `Intent: ${mp.intent}`, color: 'orange' })
  if (mp.narrative_tag) filterTags.push({ label: `Narrative: ${mp.narrative_tag}`, color: 'magenta' })
  if (mp.word) filterTags.push({ label: `Word: ${mp.word}`, color: 'lime' })
  if (mp.phrase) filterTags.push({ label: `Phrase: ${mp.phrase}`, color: 'lime' })
  if (mp.subreddit) filterTags.push({ label: `Subreddit: ${mp.subreddit}`, color: 'gold' })
  if (mp.source_urls) filterTags.push({ label: `Cluster: ${mp.source_urls.split(',').length} threads`, color: 'volcano' })
  if (mp.date_from || mp.date_to) filterTags.push({ label: `Date: ${mp.date_from || '…'} → ${mp.date_to || '…'}`, color: 'default' })

  return (
    <>
      <Drawer
        open={open} onClose={onClose}
        title={<span>{title || 'Posts'} <Tag>{data.total} results</Tag></span>}
        width={800} placement="right"
        extra={<Button icon={<DownloadOutlined />} size="small" onClick={downloadCSV}>CSV</Button>}
      >
        {filterTags.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <Space size={[4, 4]} wrap>
              {filterTags.map((ft, i) => <Tag key={i} color={ft.color}>{ft.label}</Tag>)}
            </Space>
          </div>
        )}
        {data.posts?.length > 0 ? (
          <Table
            dataSource={data.posts} columns={columns} rowKey="id" size="small"
            loading={loading}
            pagination={{
              current: page, pageSize, total: data.total, showSizeChanger: false,
              onChange: p => setPage(p), size: 'small',
            }}
          />
        ) : (
          <Empty description={loading ? "Loading..." : "No matching posts"} />
        )}
      </Drawer>

      <Modal
        open={!!detail} onCancel={() => setDetail(null)} footer={null}
        width={650} title={detail?.title || 'Post Detail'}
      >
        {detail && (
          <Descriptions bordered column={2} size="small">
            <Descriptions.Item label="Subreddit">{detail.subreddit || '—'}</Descriptions.Item>
            <Descriptions.Item label="Author">{detail.author || '—'}</Descriptions.Item>
            <Descriptions.Item label="Date">{detail.date?.split('T')[0] || '—'}</Descriptions.Item>
            <Descriptions.Item label="Score / Comments">{detail.score} / {detail.num_comments}</Descriptions.Item>
            <Descriptions.Item label="Sentiment" span={2}>
              <Space>
                {detail.sentiment_label && <Tag color={SENTIMENT_COLORS[detail.sentiment_label]}>{detail.sentiment_label}</Tag>}
                {detail.sentiment_score != null && <span>Score: {detail.sentiment_score}</span>}
              </Space>
            </Descriptions.Item>
            {detail.summary && (
              <Descriptions.Item label="Summary" span={2}>{detail.summary}</Descriptions.Item>
            )}
            {detail.intent && <Descriptions.Item label="Intent"><Tag color="blue">{detail.intent}</Tag></Descriptions.Item>}
            {detail.audience_type && <Descriptions.Item label="Audience">{detail.audience_type}</Descriptions.Item>}
            {detail.narrative_tags?.length > 0 && (
              <Descriptions.Item label="Themes" span={2}>
                <Space size={4} wrap>
                  {detail.narrative_tags.map(t => <Tag key={t} color="purple">{t}</Tag>)}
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
          </Descriptions>
        )}
      </Modal>
    </>
  )
}
