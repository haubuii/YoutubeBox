import React from 'react';
import { Platform, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { glassTheme } from '../theme/glassTheme';

interface GlassPanelProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  elevated?: boolean;
  highlightColor?: 'none' | 'emerald' | 'cyan';
}

export const GlassPanel: React.FC<GlassPanelProps> = ({
  children,
  style,
  elevated = false,
  highlightColor = 'none',
}) => {
  const borderColor =
    highlightColor === 'emerald'
      ? glassTheme.accent.emeraldBorder
      : highlightColor === 'cyan'
      ? glassTheme.accent.cyanBorder
      : glassTheme.glass.border;

  const backgroundColor =
    highlightColor === 'emerald'
      ? glassTheme.accent.emeraldSoft
      : highlightColor === 'cyan'
      ? glassTheme.accent.cyanSoft
      : elevated
      ? glassTheme.glass.surfaceElevated
      : glassTheme.glass.surface;

  const webBlurStyle =
    Platform.OS === 'web'
      ? ({
          backdropFilter: 'blur(22px)',
          WebkitBackdropFilter: 'blur(22px)',
        } as unknown as ViewStyle)
      : undefined;

  return (
    <View style={[styles.panel, { backgroundColor, borderColor }, webBlurStyle, style]}>
      {children}
    </View>
  );
};

const styles = StyleSheet.create({
  panel: {
    borderWidth: 1,
    borderRadius: glassTheme.radius.md,
    overflow: 'hidden',
  },
});
