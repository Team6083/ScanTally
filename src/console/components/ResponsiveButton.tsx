import { forwardRef, useState, type ReactNode } from 'react';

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
  // Client-only SPA: read matchMedia on the first render instead of rendering the base value first.
  const compact = useBreakpointValue({ base: true, sm: false }, { ssr: false }) ?? false;
  const [tipOpen, setTipOpen] = useState(false);
  // When this is a menu trigger, the menu's props arrive here; keep the tooltip off the open menu.
  const menuOpen = rest['aria-expanded'] === true || rest['aria-expanded'] === 'true';
  const square = compact && !trailing;

  // The tooltip is always rendered and only its `open` changes, so crossing the breakpoint or
  // opening a menu never remounts the button. As an asChild trigger the parent's id wins on the
  // button, so point the tooltip at that id or it has nothing to anchor to.
  return (
    <Tooltip
      content={label}
      ids={rest.id ? { trigger: rest.id } : undefined}
      open={compact && !menuOpen && tipOpen}
      onOpenChange={(d) => setTipOpen(d.open)}
    >
      <Button ref={ref} aria-label={label} px={square ? 0 : undefined} aspectRatio={square ? 'square' : undefined} {...rest}>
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
