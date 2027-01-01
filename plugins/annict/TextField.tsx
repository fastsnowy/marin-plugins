import { Text, View, type Signal } from "nsh";
import { Input } from "nsh/base";

export function TextField(props: {
  value: Signal<string>;
  placeholder: string;
  action?: { label: () => string; disabled: () => boolean; onPress: () => void };
}) {
  const { value, placeholder, action } = props;
  const runAction = () => {
    if (action && !action.disabled()) action.onPress();
  };

  return (
    <View class="flex-row items-center gap-1.5">
      <Input
        value={value()}
        placeholder={placeholder}
        class="flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
        onChange={(e) => value.set(e.value)}
        onSubmit={runAction}
      />
      {action ? (
        <View
          role="button"
          disabled={action.disabled()}
          onPress={runAction}
          class={
            action.disabled()
              ? "rounded-md bg-muted px-3 py-1.5 items-center"
              : "rounded-md bg-primary px-3 py-1.5 items-center"
          }
        >
          <Text
            class={
              action.disabled()
                ? "text-xs text-muted-foreground"
                : "text-xs font-medium text-primary-foreground"
            }
          >
            {action.label()}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
