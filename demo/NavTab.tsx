import React from "react";
import styled from "styled-components";

export interface NavTabProps {
  /** Sekmede varsayılan olarak gösterilen metin. */
  label: string;
  /** Hover sırasında metnin yerine geçecek ikon. */
  icon: React.ReactNode;
  /** Sekme aktifse (seçili sekme) uygulanacak vurgu. */
  active?: boolean;
  onClick?: () => void;
}

const TabButton = styled.button<{ $active?: boolean }>`
  position: relative;
  display: flex;
  align-items: center;
  height: 40px;
  padding: 0 16px;
  border: none;
  border-radius: 8px;
  background: ${({ $active }) => ($active ? "rgba(77, 163, 255, 0.15)" : "transparent")};
  color: ${({ $active }) => ($active ? "#4da3ff" : "#e8ecf4")};
  font-size: 14px;
  cursor: pointer;
  overflow: hidden;

  &:hover {
    background: ${({ $active }) => ($active ? "rgba(77, 163, 255, 0.2)" : "rgba(255, 255, 255, 0.06)")};
  }
`;

/* Metin: varsayılanda görünür, hover'da yukarı kayarak solar. */
const Label = styled.span`
  display: inline-block;
  transition: opacity 0.2s ease, transform 0.2s ease;
  opacity: 1;
  transform: translateY(0);

  ${TabButton}:hover & {
    opacity: 0;
    transform: translateY(-10px);
  }
`;

/* İkon: varsayılanda gizli, hover'da metnin bıraktığı yerden belirir. */
const IconWrap = styled.span`
  position: absolute;
  left: 16px;
  display: inline-flex;
  align-items: center;
  opacity: 0;
  transform: translateY(10px);
  transition: opacity 0.2s ease, transform 0.2s ease;

  ${TabButton}:hover & {
    opacity: 1;
    transform: translateY(0);
  }
`;

export function NavTab({ label, icon, active, onClick }: NavTabProps): React.JSX.Element {
  return (
    <TabButton type="button" $active={active} onClick={onClick}>
      <Label>{label}</Label>
      <IconWrap aria-hidden="true">{icon}</IconWrap>
    </TabButton>
  );
}
