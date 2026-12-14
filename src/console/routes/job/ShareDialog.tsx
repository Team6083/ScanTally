import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button, ButtonGroup, CloseButton, Dialog, Field, HStack, IconButton, Input, NativeSelect, Portal, Separator, Stack, Text } from '@chakra-ui/react';
import { LuCrown, LuX } from 'react-icons/lu';

import type { GeneralAccess, JobDto, ShareLevel, UserProfile } from '../../api/types';
import ConfirmDialog from '../../components/ConfirmDialog';
import UserChip from '../../components/UserChip';
import { useDebounced } from '../../hooks/useConversionRules';
import {
  useJobShares,
  useRemoveShare,
  useSetGeneralAccess,
  useSetShare,
  useTransferJob,
  useUserSearch,
} from '../../hooks/useJobs';

const GENERAL_LEVELS: GeneralAccess[] = ['off', 'view', 'edit'];
const SHARE_LEVELS: ShareLevel[] = ['viewer', 'editor'];

function errorMessage(...errors: unknown[]): string | null {
  const found = errors.find((e) => e instanceof Error);
  return found instanceof Error ? found.message : null;
}

export default function ShareDialog(props: { job: JobDto; mySub: string | undefined; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { job, mySub, open, onOpenChange } = props;
  const { t } = useTranslation();
  const { data } = useJobShares(job.id, open);
  const setGeneral = useSetGeneralAccess(job.id);
  const setShare = useSetShare(job.id);
  const removeShare = useRemoveShare(job.id);
  const transfer = useTransferJob(job.id);

  const [query, setQuery] = useState('');
  const debounced = useDebounced(query.trim(), 300);
  const { data: found } = useUserSearch(debounced);
  const [transferTarget, setTransferTarget] = useState<UserProfile | null>(null);

  const shares = data?.shares ?? [];
  const taken = new Set([job.owner.sub, ...shares.map((s) => s.sub)]);
  const results = query.trim() === debounced ? (found?.users ?? []).filter((u) => !taken.has(u.sub)) : [];
  const error = errorMessage(setGeneral.error, setShare.error, removeShare.error, transfer.error);

  return (
    <>
      <Dialog.Root open={open} onOpenChange={(d) => onOpenChange(d.open)} size="md">
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>{t('console.share.title', { name: job.name })}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap={5}>
                  <Field.Root>
                    <Field.Label>{t('console.share.generalHeading')}</Field.Label>
                    <NativeSelect.Root size="sm" disabled={setGeneral.isPending}>
                      <NativeSelect.Field
                        value={data?.generalAccess ?? job.generalAccess}
                        onChange={(e) => setGeneral.mutate(e.target.value as GeneralAccess)}
                      >
                        {GENERAL_LEVELS.map((level) => (
                          <option key={level} value={level}>
                            {t(`console.share.general.${level}`)}
                          </option>
                        ))}
                      </NativeSelect.Field>
                      <NativeSelect.Indicator />
                    </NativeSelect.Root>
                    <Field.HelperText>{t('console.share.generalHint')}</Field.HelperText>
                  </Field.Root>

                  <Separator />

                  <Stack gap={2}>
                    <Text fontWeight="medium">{t('console.share.peopleHeading')}</Text>
                    <Field.Root>
                      <Input
                        size="sm"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder={t('console.share.searchPlaceholder')}
                        aria-label={t('console.share.searchPlaceholder')}
                      />
                      <Field.HelperText>{t('console.share.searchHint')}</Field.HelperText>
                    </Field.Root>
                    {query.trim() !== '' && (
                      <Stack gap={1} borderWidth="1px" borderRadius="md" p={2}>
                        {results.length === 0 ? (
                          <Text textStyle="sm" color="fg.muted">
                            {t('console.share.noResults')}
                          </Text>
                        ) : (
                          results.map((user) => (
                            <HStack key={user.sub} justify="space-between">
                              <UserChip name={user.name} photoUrl={user.photoUrl} />
                              <ButtonGroup size="xs" variant="outline">
                                {SHARE_LEVELS.map((level) => (
                                  <Button
                                    key={level}
                                    loading={setShare.isPending}
                                    onClick={() => setShare.mutate({ sub: user.sub, level }, { onSuccess: () => setQuery('') })}
                                  >
                                    {t(`console.share.level.${level}`)}
                                  </Button>
                                ))}
                              </ButtonGroup>
                            </HStack>
                          ))
                        )}
                      </Stack>
                    )}

                    <HStack justify="space-between">
                      <UserChip name={job.owner.name} photoUrl={job.owner.photoUrl} suffix={job.owner.sub === mySub ? t('console.share.you') : undefined} />
                      <Text textStyle="sm" color="fg.muted">
                        {t('console.share.owner')}
                      </Text>
                    </HStack>
                    {shares.length === 0 && (
                      <Text textStyle="sm" color="fg.muted">
                        {t('console.share.noShares')}
                      </Text>
                    )}
                    {shares.map((share) => (
                      <HStack key={share.sub} justify="space-between">
                        <UserChip name={share.name} photoUrl={share.photoUrl} suffix={share.sub === mySub ? t('console.share.you') : undefined} />
                        <HStack gap={1}>
                          <NativeSelect.Root size="xs" width="auto">
                            <NativeSelect.Field
                              value={share.level}
                              aria-label={share.name}
                              onChange={(e) => setShare.mutate({ sub: share.sub, level: e.target.value as ShareLevel })}
                            >
                              {SHARE_LEVELS.map((level) => (
                                <option key={level} value={level}>
                                  {t(`console.share.level.${level}`)}
                                </option>
                              ))}
                            </NativeSelect.Field>
                            <NativeSelect.Indicator />
                          </NativeSelect.Root>
                          <IconButton
                            size="xs"
                            variant="ghost"
                            aria-label={t('console.share.transfer')}
                            title={t('console.share.transfer')}
                            onClick={() => setTransferTarget({ sub: share.sub, name: share.name, photoUrl: share.photoUrl })}
                          >
                            <LuCrown />
                          </IconButton>
                          <IconButton
                            size="xs"
                            variant="ghost"
                            aria-label={t('console.share.remove')}
                            title={t('console.share.remove')}
                            loading={removeShare.isPending}
                            onClick={() => removeShare.mutate(share.sub)}
                          >
                            <LuX />
                          </IconButton>
                        </HStack>
                      </HStack>
                    ))}
                    <Text textStyle="xs" color="fg.muted">
                      {t('console.share.levelNote')}
                    </Text>
                  </Stack>

                  {error && (
                    <Field.Root invalid>
                      <Field.ErrorText>{error}</Field.ErrorText>
                    </Field.Root>
                  )}
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Button size="sm" onClick={() => onOpenChange(false)}>
                  {t('console.share.done')}
                </Button>
              </Dialog.Footer>
              <Dialog.CloseTrigger asChild>
                <CloseButton size="sm" />
              </Dialog.CloseTrigger>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>

      <ConfirmDialog
        open={transferTarget !== null}
        onOpenChange={(o) => !o && setTransferTarget(null)}
        title={t('console.share.transferTitle', { name: transferTarget?.name ?? '' })}
        description={t('console.share.transferDescription')}
        confirmLabel={t('console.share.transferConfirm')}
        destructive
        isLoading={transfer.isPending}
        onConfirm={() => {
          if (transferTarget) transfer.mutate(transferTarget.sub, { onSuccess: () => setTransferTarget(null) });
        }}
      />
    </>
  );
}
