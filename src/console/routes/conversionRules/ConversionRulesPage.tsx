import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, ButtonGroup, Heading, Stack, Text } from '@chakra-ui/react';
import { LuDownload, LuPlus, LuUpload } from 'react-icons/lu';

import { exportConversionRules } from '../../api/conversionRules';
import { ApiError } from '../../api/client';
import type { ConversionRuleDto, DraftConversionRule } from '../../api/types';
import PageHeader from '../../components/PageHeader';
import { QueryState } from '../../components/QueryState';
import ResponsiveButton from '../../components/ResponsiveButton';
import {
  useConversionRulesList,
  useDeleteConversionRule,
  usePatchConversionRule,
  useReorderConversionRules,
} from '../../hooks/useConversionRules';
import { useSession } from '../../hooks/useSession';
import ImpactConfirmDialog from './ImpactConfirmDialog';
import ImportDialog from './ImportDialog';
import RuleEditorDialog from './RuleEditorDialog';
import RuleTester from './RuleTester';
import RulesTable from './RulesTable';
import { ruleSetReordered, ruleSetWithEnabled, ruleSetWithout } from './draftRules';

/** A write waiting for the admin's confirmation after seeing its impact on open jobs. */
type Pending =
  | { kind: 'delete'; rule: ConversionRuleDto; rules: DraftConversionRule[] }
  | { kind: 'toggle'; rule: ConversionRuleDto; enabled: boolean; rules: DraftConversionRule[] }
  | { kind: 'reorder'; ids: string[]; rules: DraftConversionRule[] };

export default function ConversionRulesPage() {
  const { t } = useTranslation();
  const { data: session } = useSession();
  const isAdmin = session?.isAdmin ?? false;
  const { data, isLoading, error } = useConversionRulesList();
  const rules = useMemo(() => data?.rules ?? [], [data]);
  const names = useMemo(() => new Map(rules.map((r) => [r.id, r.name])), [rules]);

  const [editTarget, setEditTarget] = useState<ConversionRuleDto | 'new' | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const remove = useDeleteConversionRule();
  const patch = usePatchConversionRule();
  const reorder = useReorderConversionRules();
  const busy = remove.isPending || patch.isPending || reorder.isPending;

  const askReorder = (ids: string[]) => {
    setNotice(null);
    setPending({ kind: 'reorder', ids, rules: ruleSetReordered(rules, ids) });
  };

  const confirm = () => {
    if (!pending) return;
    const done = { onSuccess: () => setPending(null) };
    if (pending.kind === 'delete') remove.mutate(pending.rule.id, done);
    else if (pending.kind === 'toggle') patch.mutate({ id: pending.rule.id, body: { enabled: pending.enabled } }, done);
    else {
      reorder.mutate(pending.ids, {
        ...done,
        onError: (err) => {
          // Someone else changed the rules first: the list is reloading, so drop the stale order.
          if (err instanceof ApiError && err.code === 'rules_changed') {
            setPending(null);
            setNotice(t('console.conversionRules.reorderChanged'));
          }
        },
      });
    }
  };

  const dialog = (() => {
    if (!pending) return null;
    switch (pending.kind) {
      case 'delete':
        return {
          title: t('console.conversionRules.confirm.deleteTitle'),
          description: t('console.conversionRules.confirm.deleteDescription', { name: pending.rule.name }),
          confirmLabel: t('console.conversionRules.impact.confirmDelete'),
          destructive: true,
          isLoading: remove.isPending,
          error: remove.error,
        };
      case 'toggle':
        return {
          title: t(pending.enabled ? 'console.conversionRules.confirm.enableTitle' : 'console.conversionRules.confirm.disableTitle', { name: pending.rule.name }),
          confirmLabel: t('console.conversionRules.impact.confirmToggle'),
          destructive: false,
          isLoading: patch.isPending,
          error: patch.error,
        };
      case 'reorder':
        return {
          title: t('console.conversionRules.confirm.reorderTitle'),
          description: t('console.conversionRules.confirm.reorderDescription'),
          confirmLabel: t('console.conversionRules.impact.confirmReorder'),
          destructive: false,
          isLoading: reorder.isPending,
          error: reorder.error,
        };
    }
  })();

  return (
    <>
      <PageHeader
        title={t('console.conversionRules.title')}
        subtitle={t('console.conversionRules.subtitle')}
        actions={
          <ButtonGroup size="sm">
            <ResponsiveButton variant="outline" icon={<LuDownload />} label={t('console.conversionRules.exportJson')} onClick={() => void exportConversionRules()} />
            {/* No fragment here: ButtonGroup clones its direct children with data-group-item. */}
            {isAdmin && <ResponsiveButton variant="outline" icon={<LuUpload />} label={t('console.conversionRules.importJson')} onClick={() => setImportOpen(true)} />}
            {isAdmin && <ResponsiveButton icon={<LuPlus />} label={t('console.conversionRules.add')} onClick={() => setEditTarget('new')} />}
          </ButtonGroup>
        }
      />

      <Stack gap={6}>
        {!isAdmin && session && (
          <Text fontSize="sm" color="fg.muted">
            {t('console.conversionRules.readOnlyNote')}
          </Text>
        )}
        {notice && (
          <Alert.Root status="warning">
            <Alert.Indicator />
            <Alert.Title>{notice}</Alert.Title>
          </Alert.Root>
        )}

        <QueryState isLoading={isLoading} error={error} hasData={data !== undefined}>
          {rules.length === 0 ? (
            <Text color="fg.muted">{t('console.conversionRules.empty')}</Text>
          ) : (
            <RulesTable
              rules={rules}
              isAdmin={isAdmin}
              busy={busy}
              onReorder={askReorder}
              onToggle={(rule, enabled) => setPending({ kind: 'toggle', rule, enabled, rules: ruleSetWithEnabled(rules, rule.id, enabled) })}
              onEdit={setEditTarget}
              onDelete={(rule) => setPending({ kind: 'delete', rule, rules: ruleSetWithout(rules, rule.id) })}
            />
          )}
        </QueryState>

        <Stack gap={3} maxW="4xl">
          <Heading size="md">{t('console.conversionRules.tester.heading')}</Heading>
          <Text fontSize="sm" color="fg.muted">
            {t('console.conversionRules.tester.description')}
          </Text>
          <RuleTester names={names} />
        </Stack>
      </Stack>

      {editTarget && <RuleEditorDialog rules={rules} target={editTarget === 'new' ? null : editTarget} onClose={() => setEditTarget(null)} />}
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
      {dialog && pending && (
        <ImpactConfirmDialog
          rules={pending.rules}
          {...dialog}
          onConfirm={confirm}
          onCancel={() => {
            setPending(null);
            remove.reset();
            patch.reset();
            reorder.reset();
          }}
        />
      )}
    </>
  );
}
