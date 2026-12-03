import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors, Fonts, Glass, Neon, Radius, withAlpha } from '@/constants/theme';

/**
 * Uma escolha entre poucas opções lado a lado, numa pílula só: o período dos
 * gráficos, o sexo no perfil. Para o leitor de tela é um grupo de rádios.
 * `value` pode ser `null` (nada escolhido); quem usa decide o que um toque na
 * opção já marcada faz.
 */
export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
  color = Neon.volt,
  hint,
}: {
  /** O nome do grupo, para o leitor de tela. */
  label: string;
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
  color?: string;
  /** Dica para o leitor de tela na opção marcada, como "toque de novo para desmarcar". */
  hint?: string;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.group}>
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked }}
            accessibilityLabel={option.label}
            accessibilityHint={checked ? hint : undefined}
            // Com a folga, o alvo de toque chega aos 48 de altura do grupo.
            hitSlop={4}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => [
              styles.option,
              checked && { borderColor: withAlpha(color, 0.55), backgroundColor: withAlpha(color, 0.14) },
              pressed && styles.pressed,
            ]}>
            <Text style={[styles.text, checked && { color }]} numberOfLines={1}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  group: {
    flexDirection: 'row',
    gap: 4,
    padding: 4,
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    backgroundColor: Glass.card,
  },
  option: {
    flex: 1,
    minHeight: 40,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  pressed: { opacity: 0.7 },
  text: {
    fontFamily: Fonts.label,
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    color: Colors.dark.textSecondary,
  },
});
