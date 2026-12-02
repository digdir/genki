import type { ScreenProps } from '../../screen';
import { BlockStudio } from './BlockStudio';
import { Catalogue } from './Catalogue';
import { ConnectRequest } from './ConnectRequest';
import { ImportWizard } from './ImportWizard';
import { Theme } from './Theme';
import './design.css';

const dotSegment = (segment: string | undefined) => segment === '.' || segment === '..';

export const Design = (props: ScreenProps) => {
  const [, first, second] = props.route.segments;
  if (first === 'import') return <ImportWizard {...props} />;
  if (first === 'new') return <Catalogue {...props} creating />;
  if (first === 'theme' && !second) return <Theme {...props} />;
  if (first === 'connect' && second && !dotSegment(second))
    return <ConnectRequest key={second} {...props} pending={second} />;
  if (first && second && !dotSegment(first) && !dotSegment(second))
    return <BlockStudio key={`${first}/${second}`} {...props} publisher={first} id={second} />;
  return <Catalogue {...props} />;
};
