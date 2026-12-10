import React, { useState, useEffect } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { YoutubeAuthStatus } from '../types/music.types';
import { glassTheme } from '../theme/glassTheme';
import { GlassPanel } from './GlassPanel';

interface YoutubeAccountModalProps {
  visible: boolean;
  youtubeAuth: YoutubeAuthStatus;
  onClose: () => void;
  onStartLogin: () => Promise<YoutubeAuthStatus>;
  onRefreshStatus: () => Promise<YoutubeAuthStatus>;
  onLogout: () => Promise<void>;
}

export const YoutubeAccountModal: React.FC<YoutubeAccountModalProps> = ({
  visible,
  youtubeAuth,
  onClose,
  onStartLogin,
  onRefreshStatus,
  onLogout,
}) => {
  const [isLoadingCode, setIsLoadingCode] = useState<boolean>(false);
  const [copiedNotice, setCopiedNotice] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Poll status every 4s while modal is open & pending (backup alongside instant WebSocket push)
  useEffect(() => {
    if (!visible || youtubeAuth.status !== 'pending') return;
    const timer = setInterval(() => {
      onRefreshStatus().catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [visible, youtubeAuth.status, onRefreshStatus]);

  // Auto-request device code when opening modal in signed_out state
  useEffect(() => {
    if (
      visible &&
      !youtubeAuth.loggedIn &&
      youtubeAuth.status === 'signed_out' &&
      !isLoadingCode
    ) {
      setIsLoadingCode(true);
      setLocalError(null);
      onStartLogin()
        .catch((err) => {
          setLocalError(
            err instanceof Error
              ? err.message
              : 'Không thể lấy mã đăng nhập từ máy chủ.'
          );
        })
        .finally(() => {
          setIsLoadingCode(false);
        });
    }
  }, [visible, youtubeAuth.loggedIn, youtubeAuth.status, isLoadingCode, onStartLogin]);

  const copyCodeToClipboard = (code: string) => {
    if (
      Platform.OS === 'web' &&
      typeof navigator !== 'undefined' &&
      navigator.clipboard
    ) {
      navigator.clipboard.writeText(code).catch(() => {});
      setCopiedNotice(true);
      setTimeout(() => setCopiedNotice(false), 2000);
    }
  };

  const openVerificationPage = (url: string, code: string) => {
    copyCodeToClipboard(code);
    Linking.openURL(url).catch(() => {});
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <GlassPanel elevated style={styles.card}>
          <View style={styles.headerRow}>
            <View style={styles.headerBrand}>
              <Ionicons name="logo-youtube" size={22} color={glassTheme.accent.rose} />
              <Text style={styles.title}>Tài khoản Google / YouTube</Text>
            </View>
            <Pressable onPress={onClose} hitSlop={10} style={styles.closeBtn}>
              <Ionicons name="close" size={22} color={glassTheme.text.secondary} />
            </Pressable>
          </View>

          {youtubeAuth.loggedIn ? (
            <View style={styles.signedInBox}>
              <View style={styles.profileRow}>
                {youtubeAuth.account?.photoUrl ? (
                  <Image
                    source={{ uri: youtubeAuth.account.photoUrl }}
                    style={styles.avatar}
                  />
                ) : (
                  <View style={styles.avatarFallback}>
                    <Ionicons
                      name="person"
                      size={22}
                      color={glassTheme.accent.emerald}
                    />
                  </View>
                )}

                <View style={styles.profileInfo}>
                  <View style={styles.connectedTag}>
                    <Ionicons
                      name="checkmark-circle"
                      size={13}
                      color={glassTheme.accent.emerald}
                    />
                    <Text style={styles.connectedTagText}>ĐÃ KẾT NỐI YOUTUBE</Text>
                  </View>
                  <Text numberOfLines={1} style={styles.accountName}>
                    {youtubeAuth.account?.name ?? 'Tài khoản YouTube'}
                  </Text>
                  {youtubeAuth.account?.handle && (
                    <Text style={styles.accountHandle}>
                      {youtubeAuth.account.handle}
                    </Text>
                  )}
                </View>
              </View>

              <Text style={styles.benefitNote}>
                Đề xuất trang chủ và luồng Tự động phát (Autoplay Radio) hiện đã được cá nhân hóa theo lịch sử nghe YouTube của bạn.
              </Text>

              <View style={styles.signedInActions}>
                <Pressable onPress={onClose} style={styles.doneBtn}>
                  <Text style={styles.doneBtnText}>Xong</Text>
                </Pressable>
                <Pressable
                  onPress={async () => {
                    await onLogout();
                    onClose();
                  }}
                  style={styles.logoutBtn}
                >
                  <Ionicons
                    name="log-out-outline"
                    size={16}
                    color={glassTheme.accent.rose}
                  />
                  <Text style={styles.logoutBtnText}>Ngắt kết nối</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={styles.pendingBox}>
              <Text style={styles.subtitle}>
                Liên kết nhanh bằng mã thiết bị Google chính chủ (không cần nhập mật khẩu vào ứng dụng):
              </Text>

              {(localError || youtubeAuth.error) && (
                <View style={styles.errBox}>
                  <Text style={styles.errText}>
                    {localError || youtubeAuth.error}
                  </Text>
                </View>
              )}

              {isLoadingCode || !youtubeAuth.pendingAuth ? (
                <View style={styles.loadingWrap}>
                  <ActivityIndicator size="large" color={glassTheme.accent.emerald} />
                  <Text style={styles.loadingText}>
                    Đang tạo mã liên kết Google...
                  </Text>
                  {(localError || youtubeAuth.error) && (
                    <Pressable
                      onPress={() => {
                        setIsLoadingCode(true);
                        setLocalError(null);
                        onStartLogin()
                          .catch((e) =>
                            setLocalError(e instanceof Error ? e.message : 'Lỗi kết nối')
                          )
                          .finally(() => setIsLoadingCode(false));
                      }}
                      style={styles.retryBtn}
                    >
                      <Text style={styles.retryBtnText}>Lấy lại mã mới</Text>
                    </Pressable>
                  )}
                </View>
              ) : (
                <>
                  <View style={styles.codeBox}>
                    <Text style={styles.codeLabel}>MÃ XÁC NHẬN CỦA BẠN</Text>
                    <Pressable
                      onPress={() =>
                        copyCodeToClipboard(youtubeAuth.pendingAuth?.userCode ?? '')
                      }
                    >
                      <Text selectable style={styles.userCode}>
                        {youtubeAuth.pendingAuth.userCode}
                      </Text>
                    </Pressable>
                    <Text style={styles.codeSub}>
                      {copiedNotice
                        ? '✓ Đã sao chép mã vào khay nhớ tạm!'
                        : 'Bước 1: Ghi nhớ (hoặc chạm để chép) mã trên'}
                    </Text>
                  </View>

                  <Pressable
                    onPress={() =>
                      openVerificationPage(
                        youtubeAuth.pendingAuth?.verificationUrl ??
                          'https://www.google.com/device',
                        youtubeAuth.pendingAuth?.userCode ?? ''
                      )
                    }
                    style={styles.openGoogleBtn}
                  >
                    <Ionicons
                      name="open-outline"
                      size={18}
                      color={glassTheme.text.inverse}
                    />
                    <Text style={styles.openGoogleText}>
                      Bước 2: Mở google.com/device để xác nhận
                    </Text>
                  </Pressable>

                  <View style={styles.waitingRow}>
                    <ActivityIndicator size="small" color={glassTheme.accent.cyan} />
                    <Text style={styles.waitingText}>
                      Đang chờ bạn bấm "Cho phép" trên Google... (sẽ tự động cập nhật)
                    </Text>
                  </View>
                </>
              )}
            </View>
          )}
        </GlassPanel>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: glassTheme.bg.modalOverlay,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    padding: 20,
    borderRadius: 22,
    borderColor: glassTheme.glass.borderStrong,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  headerBrand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  title: {
    color: glassTheme.text.primary,
    fontSize: 17,
    fontWeight: '800',
  },
  closeBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  subtitle: {
    color: glassTheme.text.secondary,
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 14,
  },
  errBox: {
    padding: 10,
    borderRadius: 11,
    backgroundColor: glassTheme.accent.roseSoft,
    marginBottom: 12,
  },
  errText: {
    color: glassTheme.accent.rose,
    fontSize: 12.5,
  },
  loadingWrap: {
    alignItems: 'center',
    paddingVertical: 24,
    gap: 10,
  },
  loadingText: {
    color: glassTheme.text.secondary,
    fontSize: 13,
  },
  retryBtn: {
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: glassTheme.accent.emeraldSoft,
  },
  retryBtnText: {
    color: glassTheme.accent.emerald,
    fontSize: 12.5,
    fontWeight: '700',
  },
  pendingBox: {
    gap: 4,
  },
  codeBox: {
    alignItems: 'center',
    paddingVertical: 16,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1,
    borderColor: glassTheme.accent.emeraldBorder,
    marginBottom: 12,
  },
  codeLabel: {
    color: glassTheme.text.muted,
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 1,
  },
  userCode: {
    color: glassTheme.accent.emerald,
    fontSize: 28,
    fontWeight: '900',
    letterSpacing: 2,
    marginVertical: 6,
  },
  codeSub: {
    color: glassTheme.text.secondary,
    fontSize: 12,
  },
  openGoogleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    borderRadius: 14,
    backgroundColor: glassTheme.accent.emerald,
    marginBottom: 12,
  },
  openGoogleText: {
    color: glassTheme.text.inverse,
    fontSize: 13.5,
    fontWeight: '800',
  },
  waitingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 4,
  },
  waitingText: {
    flex: 1,
    color: glassTheme.text.secondary,
    fontSize: 12,
    lineHeight: 17,
  },
  signedInBox: {
    gap: 14,
  },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 15,
    backgroundColor: 'rgba(16, 232, 154, 0.09)',
    borderWidth: 1,
    borderColor: glassTheme.accent.emeraldBorder,
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    marginRight: 12,
  },
  avatarFallback: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(16, 232, 154, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  profileInfo: {
    flex: 1,
  },
  connectedTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 2,
  },
  connectedTagText: {
    color: glassTheme.accent.emerald,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  accountName: {
    color: glassTheme.text.primary,
    fontSize: 16,
    fontWeight: '800',
  },
  accountHandle: {
    color: glassTheme.text.secondary,
    fontSize: 12,
  },
  benefitNote: {
    color: glassTheme.text.secondary,
    fontSize: 13,
    lineHeight: 19,
  },
  signedInActions: {
    flexDirection: 'row',
    gap: 10,
  },
  doneBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: glassTheme.accent.emerald,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneBtnText: {
    color: glassTheme.text.inverse,
    fontSize: 13.5,
    fontWeight: '800',
  },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: glassTheme.accent.roseSoft,
  },
  logoutBtnText: {
    color: glassTheme.accent.rose,
    fontSize: 13,
    fontWeight: '700',
  },
});
