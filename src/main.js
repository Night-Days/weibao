import { createApp } from 'vue';
import { Alert } from 'tdesign-vue-next/es/alert';
import { Button } from 'tdesign-vue-next/es/button';
import { Card } from 'tdesign-vue-next/es/card';
import { Checkbox, CheckboxGroup } from 'tdesign-vue-next/es/checkbox';
import { Collapse, CollapsePanel } from 'tdesign-vue-next/es/collapse';
import { Input } from 'tdesign-vue-next/es/input';
import { Progress } from 'tdesign-vue-next/es/progress';
import { Radio, RadioGroup } from 'tdesign-vue-next/es/radio';
import { Option, Select } from 'tdesign-vue-next/es/select';
import { Table } from 'tdesign-vue-next/es/table';
import { Tag } from 'tdesign-vue-next/es/tag';
import 'tdesign-vue-next/es/style/index.css';
import 'tdesign-vue-next/es/alert/style/index.css';
import 'tdesign-vue-next/es/button/style/index.css';
import 'tdesign-vue-next/es/card/style/index.css';
import 'tdesign-vue-next/es/checkbox/style/index.css';
import 'tdesign-vue-next/es/collapse/style/index.css';
import 'tdesign-vue-next/es/input/style/index.css';
import 'tdesign-vue-next/es/progress/style/index.css';
import 'tdesign-vue-next/es/radio/style/index.css';
import 'tdesign-vue-next/es/select/style/index.css';
import 'tdesign-vue-next/es/table/style/index.css';
import 'tdesign-vue-next/es/tag/style/index.css';
import './style.css';
import App from './App.vue';

const app = createApp(App);
for (const component of [Alert, Button, Card, Checkbox, CheckboxGroup, Collapse, CollapsePanel, Input, Option, Progress, Radio, RadioGroup, Select, Table, Tag]) {
  app.use(component);
}
app.mount('#app');
