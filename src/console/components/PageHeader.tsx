import type { ReactNode } from 'react';

import { TitleBar } from '@team6083/ui';

type PageHeaderProps = {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
} & Omit<React.ComponentProps<typeof TitleBar>, 'title' | 'description' | 'end'>;

export default function PageHeader(props: PageHeaderProps) {
  const { title, subtitle, actions, ...rest } = props;
  return (
    <TitleBar
      title={title}
      description={subtitle}
      end={actions}
      level={1}
      mb={6}
      {...rest}
    />
  );
}
