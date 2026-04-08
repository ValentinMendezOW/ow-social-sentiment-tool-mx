/**
 * TopicFilterSidebar — Checkable topic tree that filters analysis pages.
 * Mirrors the old OW Social tool's chartdata.vue topic filter.
 */
import { useEffect, useState, useMemo } from 'react'
import { Card, Tree, Button, Spin, Empty, Tag } from 'antd'
import { FilterOutlined } from '@ant-design/icons'
import api from '../api/client'

export default function TopicFilterSidebar({ projectId, runId, selectedTopics, onSelectedTopicsChange }) {
  const [loading, setLoading] = useState(false)
  const [topics, setTopics] = useState([])

  useEffect(() => {
    if (!projectId) return
    setLoading(true)
    api.get('/overview/top-topics', { params: { project_id: projectId, limit: 100 } })
      .then(r => {
        const data = Array.isArray(r.data) ? r.data : []
        setTopics(data)
        // Reset selection when topics change
        onSelectedTopicsChange([])
      })
      .catch(() => setTopics([]))
      .finally(() => setLoading(false))
  }, [projectId])

  // Build tree data grouped by topic group
  const treeData = useMemo(() => {
    const groups = {}
    for (const t of topics) {
      const g = t.group || 'Uncategorized'
      if (!groups[g]) groups[g] = []
      groups[g].push(t)
    }
    return Object.entries(groups).map(([group, items]) => ({
      title: `${group} (${items.length})`,
      key: `group::${group}`,
      children: items.map(t => ({
        title: `${t.topic} (${t.count})`,
        key: t.topic,
      })),
    }))
  }, [topics])

  const allTopicKeys = useMemo(() => topics.map(t => t.topic), [topics])

  const allSelected = selectedTopics.length === allTopicKeys.length || selectedTopics.length === 0

  const handleCheck = (checkedKeys) => {
    // Filter out group keys
    const topicKeys = checkedKeys.filter(k => !k.startsWith('group::'))
    onSelectedTopicsChange(topicKeys)
  }

  const toggleAll = () => {
    if (allSelected) {
      onSelectedTopicsChange([])
    } else {
      onSelectedTopicsChange(allTopicKeys)
    }
  }

  if (loading) return <Card size="small" title="Topic Filter"><Spin /></Card>
  if (!topics.length) return null

  const isFiltering = selectedTopics.length > 0 && selectedTopics.length < allTopicKeys.length

  return (
    <Card
      size="small"
      title={<span><FilterOutlined /> Topic Filter</span>}
      extra={
        <Button type="link" size="small" onClick={toggleAll}>
          {allSelected ? 'Deselect All' : 'Select All'}
        </Button>
      }
      style={{ marginBottom: 16 }}
      bodyStyle={{ maxHeight: 400, overflowY: 'auto', padding: '4px 8px' }}
    >
      {isFiltering && (
        <Tag color="orange" style={{ marginBottom: 8 }}>
          Showing {selectedTopics.length} of {allTopicKeys.length} topics
        </Tag>
      )}
      <Tree
        checkable
        checkedKeys={selectedTopics.length === 0 ? allTopicKeys : selectedTopics}
        onCheck={handleCheck}
        treeData={treeData}
        defaultExpandAll
        selectable={false}
        style={{ fontSize: 12 }}
      />
    </Card>
  )
}
