import { forwardRef, type ReactNode } from 'react';

import { Button, Icon, Text, useBreakpointValue, type ButtonProps } from '@chakra-ui/react';
import { Tooltip } from '@team6083/ui';

type ResponsiveButtonProps = Omit<ButtonProps, 'children'> & {
  icon: ReactNode;
  label: string;
  /** Shown after the label at every width, e.g. a chevron on a menu trigger. */
  trailing?: ReactNode;
};

/**
 * A toolbar button that shows icon + label from sm up and is a square icon-only button below
 * sm, where the label moves into a tooltip and the aria-label. Forwards its ref and props so it
 * works as an `asChild` trigger (menus, dialogs).
 */
const ResponsiveButton = forwardRef<HTMLButtonElement, ResponsiveButtonProps>(function ResponsiveButton(
  { icon, label, trailing, ...rest },
  ref,
) {
  const compact = useBreakpointValue({ base: true, sm: false }) ?? false;
  return (
    <Tooltip content={label} disabled={!compact}>
      <Button
        ref={ref}
        aria-label={label}
        px={compact && !trailing ? 0 : undefined}
        aspectRatio={compact && !trailing ? 'square' : undefined}
        {...rest}
      >
        <Icon>{icon}</Icon>
        <Text as="span" hideBelow="sm">
          {label}
        </Text>
        {trailing}
      </Button>
    </Tooltip>
  );
});

export default ResponsiveButton;
