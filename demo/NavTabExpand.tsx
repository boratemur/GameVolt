import React from "react";
import styled from "styled-components";

export interface NavTabExpandProps {
  /** Hover'da ikonun yanında beliren metin. */
  label: string;
  /** Varsayılanda tek başına görünen ikon. */
  icon: React.ReactNode;
  active?: boolean;
  onClick?: () => void;
}

/**
 * Varsayılanda dar (sadece ikon), hover'da yana doğru genişleyip
 * yanında etiketi ortaya çıkaran sekme butonu.
 * Genişlik değerleri (COLLAPSED_WIDTH/EXPANDED_WIDTH) içerikteki metne göre ayarlanmalı.
 */
const COLLAPSED_WIDTH = "44px";
const EXPANDED_WIDTH = "160px";

const TabButton = styled.button<{ $active?: boolean }>`
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 40px;
  width: ${COLLAPSED_WIDTH};
  padding: 0 13px;
  border: none;
  border-radius: 8px;
  background: ${({ $active }) => ($active ? "rgba(77, 163, 255, 0.15)" : "transparent")};
  color: ${({ $active }) => ($active ? "#4da3ff" : "#e8ecf4")};
  font-size: 14px;
  cursor: pointer;
  overflow: hidden;
  white-space: nowrap;
  transition: width 0.3s ease-in-out, background 0.2s ease;

  &:hover {
    width: ${EXPANDED_WIDTH};
    background: ${({ $active }) => ($active ? "rgba(77, 163, 255, 0.2)" : "rgba(255, 255, 255, 0.06)")};
  }
`;

const IconWrap = styled.span`
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
`;

/* Yazı: varsayılanda gizli (max-width: 0, opacity: 0),
   buton genişleyince ikonun yanında yavaşça belirir. */
const Label = styled.span`
  display: inline-block;
  margin-left: 10px;
  max-width: 0;
  opacity: 0;
  overflow: hidden;
  white-space: nowrap;
  transition: max-width 0.3s ease-in-out, opacity 0.25s ease;

  ${TabButton}:hover & {
    max-width: 120px;
    opacity: 1;
  }
`;

export function NavTabExpand({ label, icon, active, onClick }: NavTabExpandProps): React.JSX.Element {
  return (
    <TabButton type="button" $active={active} onClick={onClick}>
      <IconWrap aria-hidden="true">{icon}</IconWrap>
      <Label>{label}</Label>
    </TabButton>
  );
}
