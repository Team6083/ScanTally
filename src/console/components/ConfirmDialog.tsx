import { useState } from 'react';
import type { ReactNode } from 'react';
import { Button, ButtonGroup, CloseButton, Dialog, Input, Portal, Stack, Text } from '@chakra-ui/react';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  destructive?: boolean;
  /** When set, the confirm button stays disabled until the user types this exact text. */
  requireText?: string;
  onConfirm: () => void | Promise<void>;
  isLoading?: boolean;
}

export default function ConfirmDialog(props: ConfirmDialogProps) {
  const { open, onOpenChange, title, description, confirmLabel = 'Confirm', destructive, requireText, onConfirm, isLoading } = props;
  const [typed, setTyped] = useState('');

  const disabled = requireText !== undefined && typed !== requireText;

  return (
    <Dialog.Root open={open} onOpenChange={(d) => onOpenChange(d.open)} role="alertdialog">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{title}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={3}>
                {description && <Text color="fg.muted">{description}</Text>}
                {requireText !== undefined && (
                  <Input
                    placeholder={`Type "${requireText}" to confirm`}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                )}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button
                  colorPalette={destructive ? 'red' : 'blue'}
                  disabled={disabled}
                  loading={isLoading}
                  onClick={() => void onConfirm()}
                >
                  {confirmLabel}
                </Button>
              </ButtonGroup>
            </Dialog.Footer>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
