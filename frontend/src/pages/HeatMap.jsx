import { useEffect, useState, useCallback } from 'react'
import { Card, Spin, Select, Space, Button } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import { downloadCSV } from '../utils/csvExport'
import { filtersToParams } from '../utils/filterParams'

export default function HeatMap() {
  const { filters, projectId, runId } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState({ x_axis: [], y_axis: [], matrix: [], metric: 'count' })
  const [xAxis, setXAxis] = useState('words')
  const [yAxis, setYAxis] = useState('sentiment')
  const [metric, setMetric] = useState('count')

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})

  const openDrawer = useCallback((title, fp) => {
    setDrawerTitle(title); setDrawerFilters(fp); setDrawerOpen(true)
  }, [])

  useEffect(() => {
    if (!projectId) return
    setLoading(true)
    api.get('/analysis/heatmap', {
      params: { project_id: projectId, x_axis: xAxis, y_axis: yAxis, metric, limit: 15, ...filtersToParams(filters), ...(runId ? { run_id: runId } : {}) }
    }).then(r => {
      setData(r.data)
      setLoading(false)
    }).catch(() => setLoading(false))
  }, [xAxis, yAxis, metric, filters.keyword, filters.source, filters.dateRange, projectId, runId])

  const heatData = []
  let maxVal = 0, minVal = 0
  data.y_axis.forEach((yVal, yi) => {
    const row = data.matrix[yi] || {}
    data.x_axis.forEach((xVal, xi) => {
      const val = row[xVal] || 0
      heatData.push([xi, yi, val])
      if (val > maxVal) maxVal = val
      if (val < minVal) minVal = val
    })
  })

  const isNetSentiment = metric === 'net_sentiment'
  const option = {
    tooltip: {
      position: 'top',
      formatter: p => {
        const xLabel = data.x_axis[p.value[0]]
        const yLabel = data.y_axis[p.value[1]]
        const val = p.value[2]
        const suffix = metric === 'percentage' ? '%' : isNetSentiment ? '' : ''
        return `${xLabel} × ${yLabel}: ${val}${suffix}`
      },
    },
    grid: { left: 120, right: 60, top: 40, bottom: 80 },
    xAxis: {
      type: 'category', data: data.x_axis, splitArea: { show: true },
      axisLabel: { rotate: 45, fontSize: 11 },
    },
    yAxis: { type: 'category', data: data.y_axis, splitArea: { show: true } },
    visualMap: {
      min: isNetSentiment ? -1 : 0,
      max: isNetSentiment ? 1 : (maxVal || 1),
      calculable: true, orient: 'horizontal', left: 'center', bottom: 0,
      inRange: isNetSentiment
        ? { color: ['#ff4d4f', '#fff5e0', '#52c41a'] }
        : { color: ['#fff5e0', '#d4a843', '#8b6914'] },
    },
    series: [{
      type: 'heatmap', data: heatData,
      label: {
        show: true,
        formatter: p => {
          const v = p.value[2]
          if (v === 0) return ''
          return metric === 'percentage' ? `${v}%` : v
        },
      },
      emphasis: { itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.3)' } },
    }],
  }

  const handleCellClick = (p) => {
    const xLabel = data.x_axis[p.value[0]]
    const yLabel = data.y_axis[p.value[1]]
    const fp = {}
    if (xAxis === 'words') fp.word = xLabel
    else if (xAxis === 'phrases') fp.phrase = xLabel
    else fp.topic_name = xLabel
    if (yAxis === 'topics') fp.topic_name = yLabel
    else if (yAxis === 'sentiment') fp.sentiment = yLabel
    else fp.subreddit = yLabel
    openDrawer(`${xLabel} × ${yLabel}`, fp)
  }

  return (
    <Spin spinning={loading}>
      <div style={{ marginBottom: 16, fontWeight: 600, fontSize: 16 }}>Heat Map</div>

      <Card
        title="Cross-Analysis Heatmap"
        extra={
          <Space>
            <span>X:</span>
            <Select value={xAxis} onChange={setXAxis} style={{ width: 120 }} size="small"
              options={[
                { value: 'words', label: 'Words' },
                { value: 'phrases', label: 'Phrases' },
                { value: 'topics', label: 'Topics' },
              ]} />
            <span>Y:</span>
            <Select value={yAxis} onChange={setYAxis} style={{ width: 130 }} size="small"
              options={[
                { value: 'topics', label: 'Topics' },
                { value: 'sentiment', label: 'Sentiment' },
                { value: 'subreddit', label: 'Subreddit' },
              ]} />
            <span>Metric:</span>
            <Select value={metric} onChange={setMetric} style={{ width: 150 }} size="small"
              options={[
                { value: 'count', label: '# of posts' },
                { value: 'percentage', label: '% of row' },
                { value: 'net_sentiment', label: 'Net sentiment' },
              ]} />
            <Button icon={<DownloadOutlined />} size="small" type="text"
              onClick={() => {
                const headers = ['Y / X', ...data.x_axis]
                const rows = data.y_axis.map((y, yi) => {
                  const row = data.matrix[yi] || {}
                  return [y, ...data.x_axis.map(x => row[x] || 0)]
                })
                downloadCSV('heatmap.csv', headers, rows)
              }} />
          </Space>
        }
      >
        {data.x_axis.length > 0 && data.y_axis.length > 0 ? (
          <ReactECharts option={option} style={{ height: 500 }}
            onEvents={{ click: handleCellClick }} />
        ) : (
          <div style={{ textAlign: 'center', padding: 60, color: '#999' }}>
            Select axes and run analysis to populate the heatmap
          </div>
        )}
      </Card>

      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
