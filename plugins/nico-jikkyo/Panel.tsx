import { Marin, type SettingValues } from "@marin/host";
import { host, mount, signal, Text, View } from "nsh";
import { Button, Slider, Switch } from "nsh/base";

Marin.attach(host.params.marin as string);

interface Range {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
}

const RANGES: Range[] = [
  { key: "opacity", label: "不透明度", min: 10, max: 100, step: 5, unit: "%" },
  { key: "lines", label: "画面の行数", min: 6, max: 30, step: 1, unit: "行" },
  { key: "duration", label: "表示時間", min: 2, max: 15, step: 0.5, unit: "秒" },
  { key: "offset", label: "表示タイミング", min: -30, max: 30, step: 0.5, unit: "秒" },
];

const values = signal<SettingValues>(Marin.settings());
/** Slider values not applied yet. */
const draft = signal<Record<string, number>>({});
Marin.on("settings", (next) => values.set(next));

const pending = () => Object.keys(draft()).length > 0;

function setVisible(visible: boolean): void {
  values.set({ ...values(), visible });
  Marin.setSettings({ visible });
}

function apply(): void {
  values.set({ ...values(), ...draft() });
  Marin.setSettings(draft());
  draft.set({});
}

function RangeRow(props: { range: Range }) {
  const { key, label, min, max, step, unit } = props.range;
  const value = () => draft()[key] ?? Number(values()[key] ?? min);
  return (
    <View class="gap-1">
      <View class="flex-row justify-between">
        <Text class="text-sm text-foreground">{label}</Text>
        <Text class="text-sm text-muted-foreground">{`${value()}${unit}`}</Text>
      </View>
      <Slider
        value={value()}
        min={min}
        max={max}
        step={step}
        accessibilityLabel={label}
        trackClass="h-6 justify-center"
        indicatorClass="h-1.5 rounded-full bg-muted"
        rangeClass="rounded-full bg-primary"
        thumbClass="size-4 rounded-full bg-background border-2 border-primary"
        onChange={(event) => draft.set({ ...draft(), [key]: event.value as number })}
      />
    </View>
  );
}

function App() {
  return (
    <View class="gap-4 p-4">
      <Switch
        class="flex-row items-center gap-2"
        checked={values().visible !== false}
        trackClass="w-9 h-5 p-0.5 rounded-full bg-muted checked:bg-primary"
        thumbClass="size-4 rounded-full bg-background transition-transform checked:translate-x-4"
        onChange={(event) => setVisible(event.checked)}
      >
        <Text class="text-sm text-foreground">コメントを表示する</Text>
      </Switch>
      {RANGES.map((range) => (
        <RangeRow range={range} />
      ))}
      <View class="flex-row justify-end gap-2">
        <Button
          class="h-8 px-3 justify-center rounded-md border border-border disabled:opacity-50"
          disabled={!pending()}
          onPress={() => draft.set({})}
        >
          <Text class="text-sm text-foreground">元に戻す</Text>
        </Button>
        <Button
          class="h-8 px-3 justify-center rounded-md bg-primary disabled:opacity-50"
          disabled={!pending()}
          onPress={apply}
        >
          <Text class="text-sm text-primary-foreground">適用</Text>
        </Button>
      </View>
    </View>
  );
}

mount(App);
