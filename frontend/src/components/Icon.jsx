import arrowIcon from '../assets/arrow.svg'
import bellIcon from '../assets/bell.svg'
import chevronIcon from '../assets/chevron.svg'
import clockIcon from '../assets/clock.svg'
import crossIcon from '../assets/cross.svg'
import downloadIcon from '../assets/download.svg'
import editIcon from '../assets/edit.svg'
import exitIcon from '../assets/exit.svg'
import gridIcon from '../assets/grid.svg'
import helpIcon from '../assets/help.svg'
import homeIcon from '../assets/home.svg'
import layersIcon from '../assets/layers.svg'
import menuBurgerIcon from '../assets/menu-burger.svg'
import menuDotsIcon from '../assets/menu-dots.svg'
import menuDotsVerticalIcon from '../assets/menu-dots-vertical.svg'
import plusIcon from '../assets/plus.svg'
import searchIcon from '../assets/search.svg'
import settingsSlidersIcon from '../assets/settings-sliders.svg'
import sparkIcon from '../assets/spark.svg'
import userIcon from '../assets/user.svg'
import uploadIcon from '../assets/upload.svg'
import trashIcon from '../assets/trash.svg'

const icons = {
  arrow: arrowIcon,
  bell: bellIcon,
  chevron: chevronIcon,
  clock: clockIcon,
  close: crossIcon,
  cross: crossIcon,
  download: downloadIcon,
  dots: menuDotsIcon,
  dotsVertical: menuDotsVerticalIcon,
  edit: editIcon,
  exit: exitIcon,
  grid: gridIcon,
  help: helpIcon,
  home: homeIcon,
  layers: layersIcon,
  logout: exitIcon,
  menu: menuBurgerIcon,
  plus: plusIcon,
  search: searchIcon,
  settings: settingsSlidersIcon,
  spark: sparkIcon,
  user: userIcon,
  upload: uploadIcon,
  trash: trashIcon,
}

export function Icon({ name, size = 18, className = '' }) {
  const icon = icons[name] || icons.spark

  return (
    <span
      className={`app-icon ${className}`.trim()}
      style={{
        width: size,
        height: size,
        maskImage: `url("${icon}")`,
        WebkitMaskImage: `url("${icon}")`,
      }}
      aria-hidden="true"
    />
  )
}
