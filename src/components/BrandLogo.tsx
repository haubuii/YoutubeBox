import React from 'react';
import { Image, StyleSheet, View } from 'react-native';

interface BrandLogoProps {
  size?: number;
}

const LOGO_SOURCE = require('../../assets/logo.png');

export const BrandLogo: React.FC<BrandLogoProps> = ({ size = 38 }) => {
  const radius = Math.round(size * 0.25);

  return (
    <View
      style={[
        styles.frame,
        {
          width: size,
          height: size,
          borderRadius: radius,
        },
      ]}
    >
      <Image source={LOGO_SOURCE} resizeMode="cover" style={styles.image} />
    </View>
  );
};

const styles = StyleSheet.create({
  frame: {
    overflow: 'hidden',
    backgroundColor: '#080C16',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.10)',
  },
  image: {
    width: '100%',
    height: '100%',
  },
});
