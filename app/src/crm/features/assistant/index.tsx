// Ask in plain words: one panel on a farm's overview tab. docs/features/assistant.md
import { MessageCircleQuestion } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { AssistantPanel } from './AssistantPanel';

const ui: FeatureUi = {
  name: 'assistant',
  // reading: the answers people already have stay readable while asking is paused.
  farmPanels: [{ id: 'assistant', tab: 'overview', order: 100, title: 'Ask about this farm', icon: MessageCircleQuestion, capability: 'assistant', reading: true, wide: true, Panel: AssistantPanel }],
};
export default ui;
