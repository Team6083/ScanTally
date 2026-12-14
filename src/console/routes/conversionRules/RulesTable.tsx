import { useState } from 'react';
import type { DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Code, HStack, Icon, IconButton, Switch, Table, Text } from '@chakra-ui/react';
import { LuArrowDown, LuArrowUp, LuGripVertical, LuPencil, LuTrash2 } from 'react-icons/lu';

import type { ConversionRuleDto } from '../../api/types';
import { moveId } from './draftRules';

interface Props {
  rules: ConversionRuleDto[];
  isAdmin: boolean;
  /** True while a write is in flight: dragging and the buttons are off. */
  busy: boolean;
  onReorder: (ids: string[]) => void;
  onToggle: (rule: ConversionRuleDto, enabled: boolean) => void;
  onEdit: (rule: ConversionRuleDto) => void;
  onDelete: (rule: ConversionRuleDto) => void;
}

/** The ordered rule list. Admins reorder by dragging a row (native HTML5 drag and drop) or with the move buttons. */
export default function RulesTable({ rules, isAdmin, busy, onReorder, onToggle, onEdit, onDelete }: Props) {
  const { t } = useTranslation();
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const ids = rules.map((r) => r.id);
  const canEdit = isAdmin && !busy;

  const endDrag = () => {
    setDragId(null);
    setOverId(null);
  };

  const drop = (targetId: string) => {
    if (dragId !== null && dragId !== targetId) {
      const next = moveId(ids, ids.indexOf(dragId), ids.indexOf(targetId));
      if (next !== ids) onReorder(next);
    }
    endDrag();
  };

  const dropMarker = (id: string, index: number): string | undefined => {
    if (overId !== id || dragId === null || dragId === id) return undefined;
    // The line shows on the side the dragged rule would land on.
    return ids.indexOf(dragId) < index ? 'inset 0 -2px 0 var(--chakra-colors-blue-500)' : 'inset 0 2px 0 var(--chakra-colors-blue-500)';
  };

  return (
    <Table.ScrollArea borderWidth="1px" rounded="md">
      <Table.Root size="sm">
        <Table.Header>
          <Table.Row>
            {isAdmin && <Table.ColumnHeader w="1" />}
            <Table.ColumnHeader>{t('console.conversionRules.columns.position')}</Table.ColumnHeader>
            <Table.ColumnHeader>{t('console.conversionRules.columns.name')}</Table.ColumnHeader>
            <Table.ColumnHeader>{t('console.conversionRules.columns.pattern')}</Table.ColumnHeader>
            <Table.ColumnHeader>{t('console.conversionRules.columns.flags')}</Table.ColumnHeader>
            <Table.ColumnHeader>{t('console.conversionRules.columns.codeTemplate')}</Table.ColumnHeader>
            <Table.ColumnHeader>{t('console.conversionRules.columns.qtyTemplate')}</Table.ColumnHeader>
            <Table.ColumnHeader>{t('console.conversionRules.columns.enabled')}</Table.ColumnHeader>
            {isAdmin && <Table.ColumnHeader w="1" />}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rules.map((rule, index) => (
            <Table.Row
              key={rule.id}
              draggable={canEdit}
              onDragStart={(e: DragEvent) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', rule.id);
                setDragId(rule.id);
              }}
              onDragOver={(e: DragEvent) => {
                if (dragId === null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (overId !== rule.id) setOverId(rule.id);
              }}
              onDrop={(e: DragEvent) => {
                e.preventDefault();
                drop(rule.id);
              }}
              onDragEnd={endDrag}
              opacity={dragId === rule.id ? 0.5 : rule.enabled ? 1 : 0.65}
              boxShadow={dropMarker(rule.id, index)}
            >
              {isAdmin && (
                <Table.Cell>
                  <HStack gap={0}>
                    <Icon aria-hidden color="fg.muted" cursor={canEdit ? 'grab' : 'default'}>
                      <LuGripVertical />
                    </Icon>
                    <IconButton
                      size="2xs"
                      variant="ghost"
                      aria-label={t('console.conversionRules.moveUp', { name: rule.name })}
                      disabled={!canEdit || index === 0}
                      onClick={() => onReorder(moveId(ids, index, index - 1))}
                    >
                      <LuArrowUp />
                    </IconButton>
                    <IconButton
                      size="2xs"
                      variant="ghost"
                      aria-label={t('console.conversionRules.moveDown', { name: rule.name })}
                      disabled={!canEdit || index === rules.length - 1}
                      onClick={() => onReorder(moveId(ids, index, index + 1))}
                    >
                      <LuArrowDown />
                    </IconButton>
                  </HStack>
                </Table.Cell>
              )}
              <Table.Cell>{index + 1}</Table.Cell>
              <Table.Cell fontWeight="medium">{rule.name}</Table.Cell>
              <Table.Cell>
                <Code wordBreak="break-all">{rule.pattern}</Code>
              </Table.Cell>
              <Table.Cell>
                {rule.caseInsensitive && (
                  <Badge title={t('console.conversionRules.caseInsensitiveHint')}>{t('console.conversionRules.caseInsensitiveFlag')}</Badge>
                )}
                {rule.outputCase !== 'none' && (
                  <Badge ml={1} title={t(`console.conversionRules.outputCaseHint.${rule.outputCase}`)}>
                    {t(`console.conversionRules.outputCaseBadge.${rule.outputCase}`)}
                  </Badge>
                )}
              </Table.Cell>
              <Table.Cell>
                <Code wordBreak="break-all">{rule.codeTemplate}</Code>
              </Table.Cell>
              <Table.Cell>{rule.qtyTemplate ? <Code wordBreak="break-all">{rule.qtyTemplate}</Code> : <Text color="fg.muted">—</Text>}</Table.Cell>
              <Table.Cell>
                {isAdmin ? (
                  <Switch.Root size="sm" checked={rule.enabled} disabled={busy} onCheckedChange={(d) => onToggle(rule, d.checked)}>
                    <Switch.HiddenInput aria-label={t('console.conversionRules.toggle', { name: rule.name })} />
                    <Switch.Control />
                  </Switch.Root>
                ) : (
                  <Badge colorPalette={rule.enabled ? 'green' : 'gray'}>
                    {rule.enabled ? t('console.conversionRules.columns.enabled') : t('console.conversionRules.disabled')}
                  </Badge>
                )}
              </Table.Cell>
              {isAdmin && (
                <Table.Cell>
                  <HStack gap={0}>
                    <IconButton size="xs" variant="ghost" aria-label={t('console.conversionRules.editRule', { name: rule.name })} disabled={busy} onClick={() => onEdit(rule)}>
                      <LuPencil />
                    </IconButton>
                    <IconButton size="xs" variant="ghost" colorPalette="red" aria-label={t('console.conversionRules.deleteRule', { name: rule.name })} disabled={busy} onClick={() => onDelete(rule)}>
                      <LuTrash2 />
                    </IconButton>
                  </HStack>
                </Table.Cell>
              )}
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </Table.ScrollArea>
  );
}
